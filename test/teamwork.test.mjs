// expect, jury, relay, recipes, images, short answers, preview, wait_on_quota.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, server, cli, special, jobId } from "./helpers.mjs";
import { readVerdicts, parseExpect } from "../src/expect.mjs";
import { readMarks, rank } from "../src/jury.mjs";
import { resetDelayMs } from "../src/quota.mjs";

// CLIs that answer from `answer(prompt, n)`, n being the number of calls so far. They write what
// `files(prompt, n)` returns when the call allows it.
const KIT = `
const log = process.env.CALLS_LOG;
const calls = () => { try { return fs.readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const note = (agent, prompt) => { const n = calls().filter((c) => c.agent === agent).length + 1; fs.appendFileSync(log, JSON.stringify({ agent, prompt, cwd: process.cwd(), args: a }) + "\\n"); return n; };
`;
const codexBody = (js) => `${KIT}if (a[0] !== "exec" || a.includes("--help")) real();
else { const prompt = a.at(-1), n = note("codex", prompt), out = a[a.indexOf("-o") + 1]; const { text, files = {}, fail } = (${js})(prompt, n);
  if (fail) { console.error(fail); process.exit(1); }
  if (a.some((x) => x.includes(":workspace"))) for (const [f, t] of Object.entries(files)) fs.writeFileSync(f, t);
  fs.writeFileSync(out, text); const id = a[1] === "resume" ? a[2] : "00000000-0000-4000-8000-00000000000" + n;
  console.log(JSON.stringify({ type: "thread.started", thread_id: id })); console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } })); }`;
const claudeBody = (js) => `${KIT}if (a[0] !== "-p") real();
else { const prompt = a.at(-1), n = note("claude", prompt); const { text, files = {}, fail } = (${js})(prompt, n);
  if (fail) { console.error(fail); process.exit(1); }
  if (a.includes("acceptEdits")) for (const [f, t] of Object.entries(files)) fs.writeFileSync(f, t);
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c" + n, model: "claude-x" })); console.log(JSON.stringify({ type: "result", is_error: false, result: text, session_id: "c" + n, usage: {} })); }`;
function kit({ codex = `() => ({ text: "codex" })`, claude = `() => ({ text: "claude" })`, git = false } = {}) {
  const s = sandbox();
  s.log = join(s.root, "calls.jsonl");
  Object.assign(s.env, { CALLS_LOG: s.log, BRIGHELLA_CODEX_BIN: special(s, "codex", codexBody(codex)), BRIGHELLA_CLAUDE_BIN: special(s, "claude", claudeBody(claude)) });
  s.calls = () => (existsSync(s.log) ? readFileSync(s.log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  if (git) {
    writeFileSync(join(s.work, "a.txt"), "one\n");
    for (const c of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) assert.equal(spawnSync("git", c, { cwd: s.work }).status, 0);
  }
  return s;
}
async function withServer(s, f, extra = {}) {
  const srv = server("ask_codex,ask_claude", s.env, extra);
  try { return await f((tool, a) => srv.call(tool, { cwd: s.work, ...a }), srv); } finally { srv.kill(); }
}

test("readVerdicts: missing or double verdicts are never a pass", () => {
  const c = ["one", "two", "three", "four"];
  const v = readVerdicts("**C1: PASS** - a.js:1\n- C2: FAIL - no\nC2: PASS - yes\nC3: maybe\nC9: PASS", c);
  assert.deepEqual(v.map((x) => x.verdict), ["PASS", "FAIL", "NOT CHECKED", "NOT CHECKED"]);
  assert.equal(readVerdicts("C1: FAIL - x\nC1: PASS", ["one"])[0].verdict, "FAIL");
  assert.equal(readVerdicts("C1: PASS\nC1: FAIL - x", ["one"])[0].verdict, "FAIL");
  for (const t of ["C1: PASS or FAIL - it depends", "C1: PASS/FAIL", "C1: PASS, or FAIL?"]) assert.notEqual(readVerdicts(t, ["one"])[0].verdict, "PASS", t);
  for (const bad of [[], "x", [""], Array(11).fill("a"), ["a".repeat(501)]]) assert.throws(() => parseExpect(bad));
});

test("marks: missing or impossible marks are ignored, ties share a rank", () => {
  const m = readMarks("A: correct=9 complete=6 simple=3 - good\n**B**: correct=11 complete=1 simple=1\nC: correct=5 simple=5\nZ: correct=1 complete=1 simple=1\nD: correct=-9 complete=9 simple=9", ["A", "B", "C", "D"]);
  assert.deepEqual(Object.keys(m), ["A"]);
  assert.equal(m.A.score, 7);
  assert.equal(m.A.why, "good");
  assert.deepEqual(rank([{ n: 1, marks: [{ score: 5 }] }, { n: 2, marks: [{ score: 8.01 }] }, { n: 3, marks: [{ score: 8.02 }] }, { n: 4, marks: [] }]).map((x) => [x.n, x.rank]), [[2, 1], [3, 1], [1, 3], [4, 4]]);
});

test("resetDelayMs reads the usual messages", () => {
  assert.equal(resetDelayMs("Resets in 60h56m10s."), (60 * 3600 + 56 * 60 + 10) * 1000);
  assert.equal(resetDelayMs("try again in 5 minutes"), 300_000);
  assert.equal(resetDelayMs("Retry-After: 120"), 120_000);
  assert.equal(resetDelayMs("resets 3:30pm", new Date(2026, 0, 1, 15, 0)), 30 * 60_000);
  assert.equal(resetDelayMs("resets at 1am", new Date(2026, 0, 1, 23, 0)), 2 * 3_600_000);
  assert.equal(resetDelayMs("retry in 500ms"), 500);
  for (const t of ["usage limit reached", "resets in 1 month", "in 3 tries"]) assert.equal(resetDelayMs(t), null, t);
});

test("expect: a missing point gives the author another try, in the same session", async () => {
  const s = kit({
    codex: `(p, n) => ({ text: "try " + n, files: { "b.txt": n === 1 ? "bad" : "good" } })`,
    claude: `(p) => ({ text: p.includes("+good") ? "C1: PASS - b.txt:1" : "C1: FAIL - b.txt says bad" })`, git: true,
  });
  await withServer(s, async (call) => {
    for (const mode of ["write", "patch", "worktree"]) {
      writeFileSync(s.log, "");
      spawnSync("git", ["clean", "-fdq"], { cwd: s.work });
      const r = await call("ask_codex", { prompt: "write b", [mode]: true, expect: ["b.txt says good"] });
      assert.ok(!r.isError, r.text);
      assert.match(r.text, /^## Expected result: 1\/1 met \(checked by Claude, 2 tries\)\n- \[PASS\] b\.txt says good: b\.txt:1\n\ntry 2/, mode);
      const c = s.calls().filter((x) => x.agent === "codex");
      assert.equal(c.length, 2);
      assert.equal(c[1].args[1], "resume");
      assert.match(c[1].prompt, /not met yet\..*\n- b\.txt says good \(fail: b\.txt says bad\)/);
      if (mode === "patch") assert.ok(!existsSync(join(s.work, "b.txt")));
      if (mode === "worktree") assert.match(r.text, /branch brighella\/[0-9a-f]{8}, commit/);
    }
  });
});

test("expect: stops after max_tries and says what is not met; no verdict is not a pass", async () => {
  const s = kit({ claude: `(p) => ({ text: p.includes("hopeless") ? "C1: FAIL - still wrong" : "looks fine to me" })` });
  await withServer(s, async (call) => {
    let r = await call("ask_codex", { prompt: "x", expect: ["hopeless"] });
    assert.match(r.text, /^## Expected result: 0\/1 met \(checked by Claude, 2 tries\)\n- \[FAIL\] hopeless: still wrong/);
    r = await call("ask_codex", { prompt: "x", expect: ["vague"] });
    assert.match(r.text, /0\/1 met \(checked by Claude, 1 try\)\n- \[NOT CHECKED\] vague/);
    assert.ok((await call("ask_codex", { prompt: "x", expect: ["a"], max_tries: 9 })).isError);
  });
});

test("jury: blind marks, own mark not counted, winner computed by code, patches too", async () => {
  // Each agent gives 10 to its own answer and 4 to the other, except Claude, who gives 8 to Codex.
  const judge = (own, other) => `(p) => p.includes('<answer id=') ? { text: [...p.matchAll(/<answer id="(.)">\\n([\\s\\S]*?)<\\/answer>/g)].map((m) => m[1] + ": correct=" + (m[2].includes("${own}") ? "10 complete=10 simple=10" : "${other} complete=${other} simple=${other}") + " - because").join("\\n") } : { text: "answer-${own}", files: { "b.txt": "${own}" } }`;
  const s = kit({ codex: judge("CX", 4), claude: judge("CL", 8), git: true });
  await withServer(s, async (call) => {
    for (const patch of [false, true]) {
      const r = await call("ask_team", { mode: "jury", prompt: "who?", patch });
      assert.ok(!r.isError, r.text);
      assert.match(r.text, /1\. Codex: 8\.0\/10[\s\S]*- Claude: 8\.0, because\n2\. Claude: 4\.0\/10/);
      assert.match(r.text, /single judge/);
      assert.match(r.text, /## Best answer: Codex\nanswer-CX/);
      assert.match(r.text, /jury: won by Codex/);
      if (patch) assert.match(r.text, /Apply it: git -C/);
    }
    const p = s.calls().find((c) => c.prompt.includes("<answer id=")).prompt;
    assert.ok(!/Codex|Claude/.test(p), "the authors are not named");
    assert.ok(!existsSync(join(s.work, "b.txt")));
  });
});

test("jury: a tie and unreadable marks are said, no winner is made up", async () => {
  let s = kit({ codex: `(p) => ({ text: p.includes("<answer id=") ? "A: correct=5 complete=5 simple=5\\nB: correct=5 complete=5 simple=5" : "x" })`, claude: `(p) => ({ text: p.includes("<answer id=") ? "A: correct=5 complete=5 simple=5\\nB: correct=5 complete=5 simple=5" : "y" })` });
  await withServer(s, async (call) => assert.match((await call("ask_team", { mode: "jury", prompt: "q" })).text, /tie between/));
  s = kit({ codex: `() => ({ text: "no marks" })`, claude: `() => ({ text: "none" })` });
  await withServer(s, async (call) => { const r = await call("ask_team", { mode: "jury", prompt: "q" }); assert.match(r.text, /could not be read[\s\S]*Not ranked[\s\S]*no ranking/); });
});

test("relay: plan, code and review share a worktree; the folder is untouched", async () => {
  const s = kit({ codex: `(p) => ({ text: p.includes("step 1") ? "THE PLAN" : "KEEP" })`, claude: `(p) => ({ text: "coded", files: { "b.txt": "made" } })`, git: true });
  await withServer(s, async (call) => {
    const r = await call("ask_team", { mode: "relay", prompt: "add b", agents: ["codex", "claude"] });
    assert.ok(!r.isError, r.text);
    const [one, two, three] = s.calls();
    assert.deepEqual([one.agent, two.agent, three.agent], ["codex", "claude", "codex"]);
    assert.match(two.prompt, /THE PLAN/);
    assert.match(three.prompt, /\+made/);
    assert.equal(two.cwd, three.cwd);
    assert.ok(!existsSync(join(s.work, "b.txt")));
    assert.match(r.text, /added \(1\): b\.txt[\s\S]*Worktree: [\s\S]*relay: 3\/3 steps/);
    const rev = await call("review_job", { job_id: r.text.match(/job_id: ([0-9a-f]{8})\s*$/)[1] });
    assert.match(rev.text, /written by claude/);
  });
});

test("relay: a failed step stops it and keeps what was done; needs git to write", async () => {
  const s = kit({ codex: `(p) => (p.includes("step 1") ? { text: "plan" } : { text: "", fail: "boom" })`, claude: `() => ({ text: "coded", files: { "b.txt": "made" } })`, git: true });
  await withServer(s, async (call) => {
    const r = await call("ask_team", { mode: "relay", prompt: "add b", agents: ["codex", "claude"] });
    assert.ok(r.isError);
    assert.match(r.text, /stopped before the end: step 3\/3 \(Codex\) failed[\s\S]*## Step 2: Claude[\s\S]*added \(1\): b\.txt/);
    const free = await call("ask_team", { mode: "relay", prompt: "q", steps: [{ agent: "claude", prompt: "one" }, { agent: "claude", prompt: "two" }] });
    assert.match(free.text, /relay: 2\/2 steps/);
    assert.ok((await call("ask_team", { mode: "relay", prompt: "q", steps: [{ agent: "claude", prompt: "one" }] })).isError);
  });
  const bare = kit();
  await withServer(bare, async (call) => assert.match((await call("ask_team", { mode: "relay", prompt: "x" })).text, /needs a git repository/));
});

test("recipes: built-in, the user's own, the diff without secrets, no second filling", async () => {
  const s = kit({ git: true });
  mkdirSync(join(s.config, "recipes"), { recursive: true });
  writeFileSync(join(s.config, "recipes", "mine.json"), JSON.stringify({ description: "d", tool: "ask_codex", args: { prompt: "Do {{input}} in {{cwd}}", role: "tester" } }));
  writeFileSync(join(s.config, "recipes", "broken.json"), "{");
  writeFileSync(join(s.config, "recipes", "bad.json"), JSON.stringify({ tool: "get_job", args: {} }));
  await withServer(s, async (call) => {
    let r = await call("run_recipe", { name: "mine", input: "this {{cwd}}" });
    assert.ok(!r.isError, r.text);
    assert.ok(s.calls().at(-1).prompt.includes(`Do this {{cwd}} in ${s.work}`));
    r = await call("run_recipe", { name: "pre-release" });
    assert.ok(r.isError && /there are none/.test(r.text));
    writeFileSync(join(s.work, "a.txt"), "two\n");
    writeFileSync(join(s.work, ".env"), "TOKEN=hunter2\n");
    r = await call("run_recipe", { name: "pre-release" });
    assert.ok(!r.isError, r.text);
    const p = s.calls().at(-1).prompt;
    assert.match(p, /-one\n\+two/);
    assert.ok(!p.includes("hunter2"));
    for (const [name, re] of [["nope", /Unknown recipe .*mine/], ["../x", /Unknown recipe/], ["constructor", /Unknown recipe/], ["broken", /not valid JSON/], ["bad", /an ask_ tool/], ["find-bug", /needs input/]]) {
      r = await call("run_recipe", { name });
      assert.ok(r.isError && re.test(r.text), `${name}: ${r.text}`);
    }
  });
  assert.match(cli(s.env, "recipes").stdout, /pre-release[\s\S]*mine/);
  const run = spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "brighella.mjs"), "run", "mine", "hello"], { env: s.env, cwd: s.work, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^codex\n/);
});

test("images: native option, a note for the others, denied and missing files refused", async () => {
  const s = kit();
  const png = join(s.work, "shot.png"), secret = join(s.work, "x.pem.png"), link = join(s.work, "link.png");
  writeFileSync(png, "x"); writeFileSync(secret, "x"); writeFileSync(join(s.work, "k.pem"), "x");
  if (process.platform !== "win32") symlinkSync(join(s.work, "k.pem"), link);
  await withServer(s, async (call) => {
    assert.ok(!(await call("ask_codex", { prompt: "x", images: [png] })).isError);
    const a = s.calls().at(-1).args;
    assert.equal(a[a.indexOf("-i") + 1], png);
    assert.ok(a[a.indexOf("-i") + 2].startsWith("-"), "-i does not swallow the prompt");
    await call("ask_claude", { prompt: "x", images: [png] });
    assert.ok(s.calls().at(-1).prompt.includes(png));
    for (const bad of [["rel.png"], [join(s.work, "none.png")], [join(s.work, "k.pem")], ...(process.platform === "win32" ? [] : [[link]])]) assert.ok((await call("ask_codex", { prompt: "x", images: bad })).isError, String(bad));
  });
});

test("short: the summary only, the whole answer with get_job; preview sends nothing", async () => {
  const s = kit({ codex: `() => ({ text: "SUMMARY\\nthe point\\nDETAILS\\n" + "long ".repeat(500) })` });
  await withServer(s, async (call) => {
    const r = await call("ask_codex", { prompt: "x", short: true });
    assert.match(r.text, /^the point\n\n\[Short version/);
    assert.ok(!r.text.includes("long long"));
    assert.match((await call("get_job", { job_id: jobId(r.text) })).text, /long long/);
    const n = s.calls().length;
    const p = await call("ask_codex", { prompt: `use ghp_${"a".repeat(36)}`, preview: true, write: true, level: "deep" });
    assert.match(p.text, /nothing was sent[\s\S]*edits files in the folder[\s\S]*WARNING/);
    assert.match((await call("ask_all", { prompt: "x", preview: true })).text, /## Codex[\s\S]*## Claude/);
    assert.equal(s.calls().length, n);
  });
});

test("wait_on_quota: waits, tries again, and gives up when it would take too long", async () => {
  const s = kit({ codex: `(p, n) => (n === 1 ? { text: "", fail: "429 usage limit reached, try again in 2 minutes" } : { text: "back" })`, claude: `() => ({ text: "", fail: "quota reached. Resets in 60h1m1s" })` });
  await withServer(s, async (call) => {
    assert.match((await call("ask_codex", { prompt: "x", wait_on_quota: true })).text, /needs background=true/);
    const r = await call("ask_codex", { prompt: "x", wait_on_quota: true, background: true });
    const done = await call("get_job", { job_id: jobId(r.text), wait_s: 20 });
    assert.match(done.text, /^back[\s\S]*Waited /);
  }, { BRIGHELLA_QUOTA_WAIT_MS: "300", BRIGHELLA_FALLBACK: '["claude"]' }); // the usual fallback does not take over
  await withServer(s, async (call) => {
    const r = await call("ask_claude", { prompt: "x", wait_on_quota: true, background: true });
    const done = await call("get_job", { job_id: jobId(r.text), wait_s: 20 });
    assert.ok(done.isError);
    assert.match(done.text, /Not waiting/);
  });
});
