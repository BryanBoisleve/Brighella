// Roles, ask_team (race and debate) and the Claude Code commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, server, cli, special } from "./helpers.mjs";

const prompts = (f, name) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => name !== "claude" || x.includes("-p")).map((x) => x.join("\n"));
const listed = (s) => JSON.parse(JSON.stringify(readdirSync(join(s.state, "jobs")).filter((f) => /^[0-9a-f]{8}\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(s.state, "jobs", f), "utf8")))));

test("roles: built-in, the user's own, unknown; the title stays the task", async () => {
  const s = sandbox(), argsFile = join(s.root, "args.jsonl");
  mkdirSync(join(s.config, "roles"), { recursive: true });
  writeFileSync(join(s.config, "roles", "poet.md"), "Answer in verse.\n");
  const srv = server("ask_claude", { ...s.env, FAKE_ARGS_FILE: argsFile });
  try {
    for (const [role, re] of [["security", /security reviewer[\s\S]*The task:\nlook here/], ["poet", /Answer in verse\.\n\nThe task:\nlook here/]]) {
      const r = await srv.call("ask_claude", { prompt: "look here", cwd: s.work, role });
      assert.ok(!r.isError, r.text);
      assert.match(prompts(argsFile, "claude").pop(), re);
    }
    assert.ok(listed(s).every((j) => j.title === "look here"));
    for (const role of ["nobody", "../../etc/passwd", "constructor"]) {
      const no = await srv.call("ask_claude", { prompt: "x", cwd: s.work, role });
      assert.ok(no.isError && /Unknown role .*Roles: poet, reviewer/.test(no.text), no.text);
    }
  } finally { srv.kill(); }
  assert.match(cli(s.env, "roles").stdout, /Yours: poet/);
  assert.match(cli(s.env, "roles", "skeptic").stdout, /Act as a skeptic/);
});

test("race: the first good answer wins, the others are stopped, a failure does not win", async () => {
  const s = sandbox();
  const env = { ...s.env, FAKE_MS: "2500", BRIGHELLA_CODEX_BIN: special(s, "codex", `process.env.FAKE_MS = "30000"; real();`), BRIGHELLA_CLAUDE_BIN: special(s, "claude", `process.env.FAKE_MS = "10"; process.env.FAKE_FAIL = "broken"; real();`) };
  const srv = server("ask_codex,ask_claude,ask_gemini", env);
  try {
    const r = await srv.call("ask_team", { mode: "race", prompt: "who?", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^## Gemini won the race .*\ngemini-done/);
    assert.match(r.text, /- Codex: stopped, too late/);
    assert.match(r.text, /- Claude: failed, .*(broken|exit)/);
    assert.ok(r.ms < 20_000, `did not wait for the slow one (${r.ms} ms)`);
    assert.equal(listed(s).filter((j) => j.status === "running").length, 0, "nothing is left running");
  } finally { srv.kill(); }
});

test("race with patch: a diff wins, an agent that changed nothing does not", async () => {
  const s = sandbox();
  spawnSync("git", ["init", "-q"], { cwd: s.work });
  writeFileSync(join(s.work, "a.txt"), "a\n");
  const env = { ...s.env, BRIGHELLA_CLAUDE_BIN: special(s, "claude", `process.env.FAKE_WRITE = "new.txt"; process.env.FAKE_MS = "2500"; real();`) };
  const srv = server("ask_codex,ask_claude", env);
  try {
    const r = await srv.call("ask_team", { mode: "race", prompt: "fix", cwd: s.work, patch: true });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^## Claude won the race/);
    assert.match(r.text, /new\.txt/);
    assert.match(r.text, /- Codex: changed nothing/);
    assert.ok(!existsSync(join(s.work, "new.txt")), "the folder is not touched");
  } finally { srv.kill(); }
});

test("debate: everyone answers, then reads the others in the same session", async () => {
  const s = sandbox(), argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex,ask_claude,ask_gemini", { ...s.env, FAKE_ARGS_FILE: argsFile });
  try {
    const r = await srv.call("ask_team", { mode: "debate", prompt: "tabs or spaces?", cwd: s.work, agents: ["codex", "claude"], role: "architect" });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^Debate between Codex, Claude, 2 rounds/);
    assert.match(r.text, /## Codex \(round 1: job \w+, round 2: job \w+\)/);
    assert.match(r.text, /debate: 2\/2 agents answered/);
    const c = prompts(argsFile, "claude").filter((p) => p.includes("tabs or spaces?"));
    assert.equal(c.length, 2);
    assert.match(c[0], /software architect/);
    assert.match(c[1], /<answer from="Codex">\n[\s\S]*<\/answer>/);
    assert.doesNotMatch(c[1], /from="Claude"|job_id/);
    assert.match(c[1], /--resume/);
    for (const [extra, re] of [[{ write: true }, /never edits/], [{ patch: true }, /race and mode=jury only/], [{ rounds: 9 }, /rounds must be/], [{ agents: ["codex"] }, /at least two/]]) {
      const no = await srv.call("ask_team", { mode: "debate", prompt: "x", cwd: s.work, ...extra });
      assert.ok(no.isError && re.test(no.text), no.text);
    }
  } finally { srv.kill(); }
});

test("debate: with a single agent left, it says that there was no debate", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", { ...s.env, BRIGHELLA_CODEX_BIN: special(s, "codex", `process.env.FAKE_FAIL = "broken"; real();`) });
  try {
    const r = await srv.call("ask_team", { mode: "debate", prompt: "x", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^The debate did not take place/);
    assert.match(r.text, /## Codex \(failed\)\nround 1: /);
  } finally { srv.kill(); }
});

test("ask_team in the background is cancelled as a whole", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_MS: "30000" });
  try {
    const r = await srv.call("ask_team", { mode: "debate", prompt: "x", cwd: s.work, background: true });
    const id = r.text.match(/job (\w{8})/)[1];
    await srv.call("get_job", { job_id: id, wait_s: 1 });
    await srv.call("get_job", { job_id: id, cancel: true });
    assert.ok(listed(s).every((j) => j.status === "cancelled"), JSON.stringify(listed(s).map((j) => [j.agent, j.status])));
  } finally { srv.kill(); }
});

test("tool definitions stay under 5,000 tokens with every agent on", async () => {
  const s = sandbox();
  const on = Object.fromEntries(["MISTRAL", "GROK", "COPILOT"].map((a) => [`BRIGHELLA_${a}_ENABLED`, "true"]));
  const srv = server("ask_codex,ask_gemini,ask_mistral,ask_grok,ask_copilot", { ...s.env, ...on });
  try {
    const { tools } = (await srv.request("tools/list").promise).result;
    const chars = JSON.stringify(tools).length;
    assert.ok(chars / 4 < 5000, `${Math.round(chars / 4)} tokens (about 4 characters each)`);
  } finally { srv.kill(); }
});

test("setup writes the Claude Code commands, keeps the user's files, uninstall removes ours", () => {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex") };
  const dir = join(s.home, ".claude", "commands", "brighella");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ask.md"), "mine\n");
  const r = cli(env, "setup", "--yes", "--no-hook");
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Not replaced, these files are yours: ask\.md/);
  assert.match(readFileSync(join(dir, "debate.md"), "utf8"), /^---\ndescription: .*\nargument-hint: .*\n---\n[\s\S]*mode="debate"[\s\S]*\$ARGUMENTS\n$/);
  assert.equal(cli(env, "setup", "--yes", "--no-hook", "--no-commands").status, 0);
  assert.deepEqual(readdirSync(dir), ["ask.md"]);
  assert.equal(cli(env, "setup", "--yes", "--no-hook").status, 0);
  assert.deepEqual(readdirSync(dir), ["ask.md"], "the choice is remembered");
  assert.equal(cli(env, "setup", "--yes", "--no-hook", "--commands").status, 0);
  assert.ok(readdirSync(dir).length > 3);
  assert.equal(cli(env, "uninstall").status, 0);
  assert.deepEqual(readdirSync(dir), ["ask.md"]);
});
