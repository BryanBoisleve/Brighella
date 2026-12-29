// The project memory and the digest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { BIN, cli, sandbox, server, special } from "./helpers.mjs";
import { takeSuggestion } from "../src/memory.mjs";

const CODEX = `const prompt = a.at(-1);
if (a[0] !== "exec" || a.includes("--help")) real();
else { fs.appendFileSync(process.env.CALLS, JSON.stringify(prompt) + "\\n"); fs.writeFileSync(a[a.indexOf("-o") + 1], process.env.ANSWER || "A: correct=5 complete=5 simple=5 - x\\nB: correct=5 complete=5 simple=5 - x");
  console.log(JSON.stringify({ type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" })); console.log(JSON.stringify({ type: "turn.completed", usage: {} })); }`;
function lab() {
  const s = sandbox();
  Object.assign(s.env, { CALLS: join(s.root, "calls.jsonl"), BRIGHELLA_CODEX_BIN: special(s, "codex", CODEX) });
  const g = (...a) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: s.work }).status, 0);
  writeFileSync(join(s.work, "a.txt"), "one\n");
  mkdirSync(join(s.work, "sub"));
  g("init", "-q"); g("add", "-A"); g("commit", "-qm", "x"); g("worktree", "add", "-q", join(s.root, "wt"));
  s.mem = (...a) => spawnSync(process.execPath, [BIN, "memory", ...a], { env: s.env, cwd: s.work, encoding: "utf8" });
  s.prompts = () => (existsSync(s.env.CALLS) ? readFileSync(s.env.CALLS, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  s.ask = async (tool, a, env = {}) => { const srv = server("ask_codex,ask_claude", s.env, env); try { return await srv.call(tool, { cwd: s.work, prompt: "QUESTION", level: "quick", ...a }); } finally { srv.kill(); } };
  return s;
}
const KEY = `sk-${"a".repeat(30)}`;

test("memory: goes with every call on the project, worktrees and subfolders included, and nowhere else", async () => {
  const s = lab();
  await s.ask("ask_codex", {});
  assert.equal(s.prompts()[0], "QUESTION", "nothing is added without a memory");
  assert.match(s.mem("add", "Tests run with npm test").stdout, /1 {2}- Tests run with npm test/);
  for (const cwd of [s.work, join(s.work, "sub"), join(s.root, "wt")]) await s.ask("ask_codex", { cwd });
  for (const p of s.prompts().slice(1)) assert.match(p, /<project_memory>\n- Tests run with npm test\n<\/project_memory>\n\nQUESTION$/);
  await s.ask("ask_codex", { cwd: s.home });
  assert.equal(s.prompts().at(-1), "QUESTION");
  assert.match((await s.ask("ask_codex", { preview: true })).text, /project memory included/);
  assert.ok(!readdirSync(s.work).some((f) => /memory/.test(f)), "never in the repository");
  await s.ask("ask_team", { mode: "jury", agents: ["codex", "claude"] });
  const marks = s.prompts().find((p) => /correct=N/.test(p));
  assert.ok(marks && !marks.includes("project_memory"), "judges see the answers only");
  assert.match(s.mem("forget", "1").stdout, /empty/);
});

test("memory: a key or a text too long is refused, also when the file was written by hand", async () => {
  const s = lab();
  assert.match(s.mem("add", KEY).stderr, /key or a token/);
  assert.match(s.mem("add", "x".repeat(4100)).stderr, /at most 4000 bytes/);
  assert.match(s.mem("add", "fine").stdout, /fine/);
  const dir = join(s.config, "memory");
  writeFileSync(join(dir, readdirSync(dir)[0]), KEY);
  assert.match((await s.ask("ask_codex", {})).text, /cannot be sent/);
  assert.equal(s.prompts().length, 0);
});

test("memory: a suggestion is not used before the user accepts it", async () => {
  const s = lab(), env = { ANSWER: "The answer.\n\nMEMORY: Ports start at 4000." };
  assert.match((await s.ask("ask_codex", {}, env)).text, /MEMORY: Ports/, "off by default: the answer is left alone");
  assert.ok(!s.prompts()[0].includes("MEMORY:"));
  const on = { ...env, BRIGHELLA_MEMORY_SUGGEST: "true" };
  const r = await s.ask("ask_codex", {}, on);
  assert.match(r.text, /^The answer\.\n\n---\n[\s\S]*Suggested for the project memory, not used until/);
  await s.ask("ask_codex", {}, on);
  assert.ok(!s.prompts().at(-1).includes("Ports start"));
  const id = s.mem().stdout.match(/^ {2}([0-9a-f]{8}) {2}Ports/m)[1];
  assert.equal(s.mem().stdout.match(/Ports start/g).length, 1, "the same one is not kept twice");
  assert.match(s.mem("accept", id).stdout, /1 {2}- Ports start at 4000/);
  assert.match(s.mem("accept", id).stderr, /No suggestion/);
  await s.ask("ask_codex", {});
  assert.match(s.prompts().at(-1), /Ports start at 4000/);
  await s.ask("ask_codex", {}, { ...on, ANSWER: `ok\nMEMORY: the key is ${KEY}` });
  assert.ok(!s.mem().stdout.includes("Suggested"));
});

test("takeSuggestion: only the very last line", () => {
  assert.deepEqual(takeSuggestion("a\n**MEMORY:** b"), { answer: "a", line: "b" });
  assert.deepEqual(takeSuggestion("MEMORY: b\nmore"), { answer: "MEMORY: b\nmore", line: null });
});

test("digest: causes, comparison with the days before, and nothing concluded from a few calls", () => {
  const s = sandbox();
  mkdirSync(s.state, { recursive: true });
  const at = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
  const call = (agent, status, d, quota = false) => ({ ts: at(d), event: "call", agent, status, quota, ms: 1000 });
  const log = [...Array(6).fill().map(() => call("codex", "ok", 10)), ...Array(3).fill().map(() => call("codex", "timeout", 2)), ...Array(3).fill().map(() => call("codex", "ok", 1)),
    call("claude", "failed", 1), call("claude", "failed", 1), call("claude", "failed", 1, true)];
  writeFileSync(join(s.state, "brighella.log"), log.map((x) => JSON.stringify(x)).join("\n") + "\n");
  const out = cli(s.env, "digest").stdout;
  assert.match(out, /Last 7 days: 9 calls, 3 ended well \(6 calls in the 7 days before\)/);
  assert.match(out, /Codex ran out of time on 3 of 6 calls/);
  assert.match(out, /Codex does worse than the 7 days before: 50% of calls ended well, 100% then/);
  assert.match(out, /Claude +0 of 3 ended well \(1 quota, 2 failed otherwise\)/);
  assert.ok(!/- Claude/.test(out), "three calls prove nothing");
  assert.match(out, /ask_auto cannot compare your agents yet: it takes 3 results for two of them \(now Codex 0, Claude 0\)/);
  assert.equal(JSON.parse(cli(s.env, "digest", "--days", "30", "--json").stdout).calls, 15);
  assert.match(cli(sandbox().env, "digest").stdout, /No calls/);
  assert.equal(cli(s.env, "digest", "--days", "x").status, 1);
});
