// A relay that waits for the user, that stops half way, that goes on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { cli, jobId, sandbox, server, sleep, special } from "./helpers.mjs";

// Codex plans and reviews, Claude writes. CLAUDE_DO: "ok", "fail" (after half the work) or "hang".
const CODEX = `const prompt = a.at(-1);
if (a[0] !== "exec" || a.includes("--help")) real();
else { fs.appendFileSync(process.env.CALLS, JSON.stringify({ agent: "codex", prompt }) + "\\n");
  fs.writeFileSync(a[a.indexOf("-o") + 1], prompt.includes("Review the change") ? "KEEP" : "THE PLAN");
  console.log(JSON.stringify({ type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" })); console.log(JSON.stringify({ type: "turn.completed", usage: {} })); }`;
const CLAUDE = `import { spawn } from "node:child_process"; const prompt = a.at(-1), how = process.env.CLAUDE_DO || "ok";
if (a[0] !== "-p") real();
else { fs.appendFileSync(process.env.CALLS, JSON.stringify({ agent: "claude", prompt }) + "\\n");
  if (how !== "ok") fs.writeFileSync("half.txt", "half");
  if (how === "fail") { console.error("429 usage limit"); process.exit(1); }
  if (how === "hang") { // with a program of its own, which on Windows outlives it
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", detached: process.platform === "win32" }); setTimeout(() => {}, 60000); }
  else { fs.writeFileSync("b.txt", "done\\n"); console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c1", model: "claude-x" })); console.log(JSON.stringify({ type: "result", is_error: false, result: "coded", session_id: "c1", usage: {} })); } }`;
const git = (cwd, ...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function lab(extra = {}) {
  const s = sandbox();
  Object.assign(s.env, { CALLS: join(s.root, "calls.jsonl"), BRIGHELLA_CODEX_BIN: special(s, "codex", CODEX), BRIGHELLA_CLAUDE_BIN: special(s, "claude", CLAUDE), BRIGHELLA_GEMINI_BIN: join(s.root, "none"), ...extra });
  writeFileSync(join(s.work, "a.txt"), "one\n");
  git(s.work, "init", "-q"); git(s.work, "add", "-A"); git(s.work, "commit", "-qm", "x");
  s.calls = () => readFileSync(s.env.CALLS, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  s.state = (id) => join(s.env.BRIGHELLA_STATE_DIR, "jobs", `${id}.relay.json`);
  s.meta = (id) => JSON.parse(readFileSync(join(s.env.BRIGHELLA_STATE_DIR, "jobs", `${id}.json`), "utf8"));
  s.ask = async (a, env = {}) => { const srv = server("ask_codex,ask_claude", s.env, env); try { return await srv.call("ask_team", { mode: "relay", prompt: "add b", cwd: s.work, level: "quick", agents: ["codex", "claude"], ...a }); } finally { srv.kill(); } };
  s.wt = (id) => join(s.env.BRIGHELLA_STATE_DIR, "worktrees", id);
  return s;
}
const STEPS = [{ agent: "codex", prompt: "Plan it" }, { agent: "claude", write: true, prompt: "Code it" }, { agent: "codex", role: "reviewer", prompt: "Review the change" }];

test("relay: it waits after the plan, then follows what the user said", async () => {
  const s = lab();
  const r = await s.ask({ steps: STEPS, approve_plan: true });
  assert.ok(!r.isError, r.text);
  assert.match(r.text, /waiting for the user before step 2 of 3 \(Claude, which writes[\s\S]*THE PLAN/);
  const id = jobId(r.text);
  assert.equal(s.meta(id).status, "waiting");
  assert.equal(s.calls().length, 1);
  if (process.platform !== "win32") assert.equal((await import("node:fs")).statSync(s.state(id)).mode & 0o777, 0o600);
  assert.match((await s.ask({ resume: id, preview: true })).text, /step 2 of 3: claude/);
  const done = await s.ask({ resume: id, note: "use one file only" }); // another process
  assert.match(done.text, /all finished[\s\S]*added \(1\): b\.txt[\s\S]*relay: 3\/3 steps/);
  assert.equal(jobId(done.text), id);
  assert.match(s.calls()[1].prompt, /THE PLAN[\s\S]*to follow:\n- after step 1: use one file only/);
  assert.ok(!existsSync(join(s.work, "b.txt")));
  assert.ok(!existsSync(s.state(id)), "nothing left to go on with");
  assert.match((await s.ask({ resume: id })).text, /nothing left to do/);
  assert.equal(git(s.wt(id), "rev-list", "--count", "HEAD"), "3", "one commit for the whole change");
});

test("relay: a failed step can be tried again, without what it left half done", async () => {
  const s = lab();
  const r = await s.ask({ steps: STEPS }, { CLAUDE_DO: "fail" });
  assert.ok(r.isError);
  const id = r.text.match(/resume="([0-9a-f]{8})"/)[1];
  const done = await s.ask({ resume: id });
  assert.match(done.text, /put aside, in commit ([0-9a-f]{10})/);
  assert.match(done.text, /added \(1\): b\.txt/);
  assert.equal(git(s.work, "show", `refs/brighella/${id}-interrupted:half.txt`), "half");
  assert.equal(s.calls().filter((c) => c.prompt.includes("Plan it")).length, 1, "the plan is not asked again");
});

test("relay: it goes on after its process was killed; one window at a time", async () => {
  const s = lab();
  const srv = server("ask_codex,ask_claude", s.env, { CLAUDE_DO: "hang" });
  srv.call("ask_team", { mode: "relay", prompt: "add b", cwd: s.work, level: "quick", steps: STEPS });
  for (let i = 0; i < 200 && !(existsSync(s.env.CALLS) && s.calls().length === 2); i++) await sleep(50);
  const id = readdirSync(join(s.env.BRIGHELLA_STATE_DIR, "jobs")).find((f) => f.endsWith(".relay.json")).slice(0, 8);
  assert.match((await s.ask({ resume: id })).text, /is running/);
  await sleep(300);
  srv.proc.kill("SIGKILL");
  await sleep(300);
  // The agent outlived its server and could still write.
  const { text } = await s.ask({ resume: id });
  assert.match(text, /process \d+\) of relay \w+ is still working in its worktree/);
  const agentPid = Number(text.match(/process (\d+)/)[1]);
  process.kill(process.platform === "win32" ? agentPid : -agentPid, "SIGKILL");
  await sleep(500);
  const two = await Promise.all([s.ask({ resume: id }), s.ask({ resume: id })]);
  assert.equal(two.filter((r) => !r.isError).length, 1, two.map((r) => r.text).join("\n=====\n"));
  assert.match(two.find((r) => !r.isError).text, /relay: 3\/3 steps/);
  assert.match(two.find((r) => r.isError).text, /is running|nothing left to do/);
});

test("relay: refused when its worktree changed or is gone; nothing kept with keep_prompts=false", async () => {
  const s = lab();
  const id = jobId((await s.ask({ steps: STEPS, approve_plan: true })).text);
  writeFileSync(join(s.wt(id), "mine.txt"), "mine");
  assert.match((await s.ask({ resume: id })).text, /has changed since it stopped/);
  assert.equal(readFileSync(join(s.wt(id), "mine.txt"), "utf8"), "mine");
  assert.equal(s.meta(id).status, "waiting");
  rmSync(s.wt(id), { recursive: true, force: true });
  assert.match((await s.ask({ resume: id })).text, /is gone/);
  assert.match((await s.ask({ resume: "00000000" })).text, /Unknown job/);

  const p = lab({ BRIGHELLA_KEEP_PROMPTS: "false" });
  const r = await p.ask({ steps: STEPS }, { CLAUDE_DO: "fail" });
  assert.ok(!/resume=/.test(r.text));
  assert.ok(!readdirSync(join(p.env.BRIGHELLA_STATE_DIR, "jobs")).some((f) => f.endsWith(".relay.json")));
  const w = jobId((await p.ask({ steps: STEPS, approve_plan: true })).text);
  assert.ok(existsSync(p.state(w)), "needed while the user is asked");
  assert.match(cli(p.env, "resume", w, "go").stdout, /relay: 3\/3 steps/);
  assert.ok(!existsSync(p.state(w)));
});

test("relay: agent=auto in a step, and resume from the command line with an edited plan", async () => {
  const s = lab();
  const steps = [{ ...STEPS[0], agent: "auto", pause: true }, ...STEPS.slice(1)];
  const id = jobId((await s.ask({ steps })).text);
  const plan = join(s.root, "plan.md");
  writeFileSync(plan, "MY OWN PLAN");
  const r = cli(s.env, "resume", id, "--plan", plan);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /edited by the user\)\nMY OWN PLAN/);
  assert.match(s.calls()[1].prompt, /edited_by="the user">\nMY OWN PLAN/);
});

// What a crash leaves, made by hand: the state as it was written, the job still "running" in a dead process.
const cut = (s, id, change = {}) => {
  const f = join(s.env.BRIGHELLA_STATE_DIR, "jobs", `${id}.json`);
  writeFileSync(f, JSON.stringify({ ...s.meta(id), status: "running", pid: 999999 }));
  writeFileSync(s.state(id), JSON.stringify({ ...JSON.parse(readFileSync(s.state(id), "utf8")), ...change }));
};

test("relay: cut between the state and the commit, or while the result is put together", async () => {
  const s = lab();
  const steps = [STEPS[0], { ...STEPS[1], pause: true }, STEPS[2]]; // stops with the code written
  // The state names the commit of step 2, the branch has not moved yet, the files are there.
  let id = jobId((await s.ask({ steps })).text);
  let st = JSON.parse(readFileSync(s.state(id), "utf8"));
  const prev = git(s.wt(id), "rev-parse", "HEAD~1");
  git(s.wt(id), "reset", "-q", "--hard", prev);
  assert.match((await s.ask({ resume: id })).text, /has changed since it stopped/, "the user went back: not undone in silence");
  git(s.wt(id), "reset", "-q", "--hard", st.head);
  git(s.wt(id), "reset", "-q", "--soft", prev);
  cut(s, id, { prev });
  let r = await s.ask({ resume: id });
  assert.match(r.text, /added \(1\): b\.txt[\s\S]*3\/3 steps/);
  assert.equal(s.calls().filter((c) => c.prompt.includes("Code it")).length, 1, "the code is not written twice");

  // The end: the steps already made into one commit on the base, or only taken apart.
  for (const commit of [true, false]) {
    id = jobId((await s.ask({ steps })).text);
    st = JSON.parse(readFileSync(s.state(id), "utf8"));
    git(s.wt(id), "reset", "-q", "--soft", st.iso.base);
    const final = git(s.wt(id), "write-tree");
    if (commit) git(s.wt(id), "commit", "-qm", "all");
    cut(s, id, { final });
    r = await s.ask({ resume: id });
    assert.match(r.text, /added \(1\): b\.txt[\s\S]*3\/3 steps/, r.text);
    assert.equal(readFileSync(join(s.wt(id), "b.txt"), "utf8"), "done\n");
  }
});

test("relay: an error while the result is put together leaves it resumable", async () => {
  const s = lab();
  const id = jobId((await s.ask({ steps: [STEPS[0], { ...STEPS[1], pause: true }, STEPS[2]] })).text), patch = join(s.env.BRIGHELLA_STATE_DIR, "jobs", `${id}.patch`);
  mkdirSync(patch);
  assert.ok((await s.ask({ resume: id })).isError);
  rmSync(patch, { recursive: true });
  assert.match((await s.ask({ resume: id })).text, /added \(1\): b\.txt[\s\S]*3\/3 steps/);
  assert.equal(s.calls().filter((c) => c.prompt.includes("Review the change")).length, 1);
});

test("relay: after a failure, the user's edits, branch and earlier leftovers are kept", async () => {
  const s = lab();
  const id = (await s.ask({ steps: STEPS }, { CLAUDE_DO: "fail" })).text.match(/resume="([0-9a-f]{8})"/)[1];
  writeFileSync(join(s.wt(id), "mine.txt"), "mine");
  for (const preview of [true, false]) assert.match((await s.ask({ resume: id, preview })).text, /has changed since it stopped/);
  assert.equal(readFileSync(join(s.wt(id), "mine.txt"), "utf8"), "mine");
  rmSync(join(s.wt(id), "mine.txt"));
  git(s.wt(id), "switch", "-qc", "my-work");
  assert.match((await s.ask({ resume: id })).text, /is on branch my-work/);
  git(s.wt(id), "switch", "-q", `brighella/${id}`);
  // Interrupted twice: the first leftover stays reachable from the second.
  assert.ok((await s.ask({ resume: id }, { CLAUDE_DO: "fail" })).isError);
  const first = git(s.work, "rev-parse", `refs/brighella/${id}-interrupted`);
  assert.ok(!(await s.ask({ resume: id })).isError);
  git(s.work, "merge-base", "--is-ancestor", first, `refs/brighella/${id}-interrupted`);
});

test("relay: an agent that outlived its server is seen without any lock; background off is said first", async () => {
  const s = lab();
  const id = (await s.ask({ steps: STEPS }, { CLAUDE_DO: "fail" })).text.match(/resume="([0-9a-f]{8})"/)[1];
  const child = s.meta(id).children.at(-1), f = join(s.env.BRIGHELLA_STATE_DIR, "jobs", `${child}.json`), was = readFileSync(f, "utf8");
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", detached: true });
  writeFileSync(f, JSON.stringify({ ...JSON.parse(was), status: "running", agentPid: other.pid, started: Date.now() }));
  assert.match((await s.ask({ resume: id })).text, /is still working in its worktree/);
  writeFileSync(f, JSON.stringify({ ...JSON.parse(was), status: "running", agentPid: other.pid, started: Date.now() - 2 * 86_400_000 }));
  s.env.BRIGHELLA_ALLOW_BACKGROUND = "false";
  assert.match((await s.ask({ resume: id, background: true })).text, /allow_background is off/);
  assert.equal(s.meta(id).status, "failed", "not reopened");
  assert.match(cli(s.env, "resume", id).stdout, /relay: 3\/3 steps/);
  other.kill("SIGKILL");
});
