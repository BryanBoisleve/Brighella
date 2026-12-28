// 0.4 features end to end through the MCP server, with the fake CLIs: panel, swarm, list_jobs,
// patch, worktree, review_by, fallback, Mistral, cancel from a watch window, daily cap, stats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, symlinkSync, utimesSync, rmSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, cli, fake, sleep, jobId } from "./helpers.mjs";

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8", env: gitEnv });
function repo(dir) {
  git(dir, "init", "-q");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
}
const withMistral = (env) => ({ ...env, BRIGHELLA_MISTRAL_BIN: fake("vibe"), BRIGHELLA_MISTRAL_ENABLED: "true", BRIGHELLA_VIBE_HOME: join(env.BRIGHELLA_STATE_DIR, "vh"), VIBE_BYPASS_TOOL_PERMISSIONS: "true", VIBE_HOME_USER: join(env.BRIGHELLA_STATE_DIR, "user-vibe") });

test("ask_all: same question to several agents, read-only, one section each", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex,ask_gemini", { ...s.env, FAKE_ARGS_FILE: argsFile });
  try {
    const r = await srv.call("ask_all", { prompt: "review this", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^ask_all: the same question went to Codex, Gemini/);
    assert.match(r.text, /## Codex \(job [0-9a-f]{8}, \d+ s\)\nfait/);
    assert.match(r.text, /## Gemini \(job [0-9a-f]{8}, \d+ s\)\ngemini-done/);
    assert.match(r.text, /ask_all: 2\/2 succeeded/);
    const lines = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const codexRun = lines.find((a) => a[0] === "exec" && a.includes("-C"));
    assert.ok(codexRun.join(" ").includes(':read-only'), "Codex runs read-only in a panel");
    const g = jobId(r.text.split("ask_all: 2/2")[1]);
    const again = await srv.call("get_job", { job_id: g });
    assert.match(again.text, /## Gemini/);
    const list = await srv.call("list_jobs", {});
    assert.match(list.text, new RegExp(`${g}\\s+done\\s+ask_all`));
  } finally { srv.kill(); }
});

test("ask_all: an unknown or failing agent is reported without failing the panel", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", { ...s.env, BRIGHELLA_CLAUDE_BIN: join(s.root, "missing") });
  try {
    const bad = await srv.call("ask_all", { prompt: "x", cwd: s.work, agents: ["gemini"] });
    assert.ok(bad.isError && /not available here/.test(bad.text), bad.text);
    const r = await srv.call("ask_all", { prompt: "x", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /## Claude \(failed[^)]*\)\nClaude failed .*ENOENT|## Claude \(failed\)\nclaude not found/);
    assert.match(r.text, /ask_all: 1\/2 succeeded/);
  } finally { srv.kill(); }
});

test("ask_swarm: parallel tasks, cap respected, writes in one repo get worktrees", async () => {
  const s = sandbox();
  repo(s.work);
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_MS: "3000" });
  try {
    // Warm-up: the first call also probes each CLI's options once.
    await srv.call("ask_swarm", { tasks: [{ agent: "codex", prompt: "w", cwd: s.work }, { agent: "claude", prompt: "w", cwd: s.work }] });
    const t0 = Date.now();
    const r = await srv.call("ask_swarm", {
      max_parallel: 3,
      tasks: [
        { agent: "codex", prompt: "one", cwd: s.work, write: true, label: "first" },
        { agent: "claude", prompt: "two", cwd: s.work, write: true },
        { agent: "codex", prompt: "three", cwd: s.work },
      ],
    }, undefined);
    assert.ok(!r.isError, r.text);
    assert.ok(Date.now() - t0 < 7000, `tasks ran in parallel, not one after the other (>= 9000 ms) (${Date.now() - t0} ms)`);
    assert.match(r.text, /## Task 1: Codex, first \(worktree\)/);
    assert.match(r.text, /## Task 2: Claude \(worktree\)/);
    assert.match(r.text, /## Task 3: Codex \(job/);
    assert.equal(readFileSync(join(s.work, "a.txt"), "utf8"), "one\n");
    assert.match(r.text, /swarm: 3\/3 succeeded/);
  } finally { srv.kill(); }
});

test("ask_swarm: more tasks than max_parallel run in the background", async () => {
  const s = sandbox();
  const srv = server("ask_codex", { ...s.env, FAKE_MS: "200", BRIGHELLA_MAX_PARALLEL: "2" });
  try {
    const tasks = Array.from({ length: 4 }, (_, i) => ({ agent: "codex", prompt: `t${i}`, cwd: s.work }));
    const r = await srv.call("ask_swarm", { tasks });
    assert.match(r.text, /Started swarm job ([0-9a-f]{8}) in the background \(4 tasks\)/);
    const id = r.text.match(/job ([0-9a-f]{8})/)[1];
    const done = await srv.call("get_job", { job_id: id, wait_s: 20 });
    assert.match(done.text, /swarm: 4\/4 succeeded/);
    assert.equal((done.text.match(/## Task/g) || []).length, 4);
  } finally { srv.kill(); }
});

test("patch=true: the folder is untouched, a patch file applies the change", async () => {
  const s = sandbox();
  repo(s.work);
  writeFileSync(join(s.work, "a.txt"), "uncommitted\n"); // the copy starts from the current state
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "new.txt" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, patch: true });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /Files changed: 1\nadded \(1\): new\.txt/);
    assert.match(r.text, /Patch mode: your folder was not touched/);
    assert.ok(!existsSync(join(s.work, "new.txt")), "nothing written in the folder");
    const patchFile = r.text.match(/Patch: (.+\.patch)/)[1];
    assert.match(readFileSync(patchFile, "utf8"), /\+written by fake codex/);
    const apply = git(s.work, "apply", patchFile);
    assert.equal(apply.status, 0, apply.stderr);
    // git may write CRLF on Windows (core.autocrlf): compare the content, not the line endings.
    assert.equal(readFileSync(join(s.work, "new.txt"), "utf8").replace(/\r\n/g, "\n"), "written by fake codex\n");
    assert.doesNotMatch(git(s.work, "worktree", "list").stdout, /worktrees/, "the throwaway worktree is removed");
  } finally { srv.kill(); }
});

test("patch=true outside git: a copy without secrets, the patch applies", async () => {
  const s = sandbox();
  writeFileSync(join(s.work, "keep.txt"), "k\n");
  writeFileSync(join(s.work, ".env"), "SECRET=1\n");
  const srv = server("ask_claude", { ...s.env, FAKE_WRITE: "made.txt" });
  try {
    const r = await srv.call("ask_claude", { prompt: "x", cwd: s.work, patch: true });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /added \(1\): made\.txt/);
    assert.ok(!existsSync(join(s.work, "made.txt")));
    const patchFile = r.text.match(/Patch: (.+\.patch)/)[1];
    assert.equal(spawnSync("git", ["apply", patchFile], { cwd: s.work, encoding: "utf8" }).status, 0);
    assert.ok(existsSync(join(s.work, "made.txt")));
  } finally { srv.kill(); }
});

test("worktree=true: a branch with the change, no lock on the folder, continue in the worktree", async () => {
  const s = sandbox();
  repo(s.work);
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "w.txt" });
  try {
    const r = await srv.call("ask_codex", { prompt: "make w", cwd: s.work, worktree: true });
    assert.ok(!r.isError, r.text);
    const branch = r.text.match(/branch (brighella\/[0-9a-f]{8})/)[1];
    const wt = r.text.match(/Worktree: (\S+) \(branch/)[1];
    assert.ok(existsSync(join(wt, "w.txt")));
    assert.ok(!existsSync(join(s.work, "w.txt")));
    assert.match(git(s.work, "log", "--oneline", branch).stdout, /brighella [0-9a-f]{8}: make w/);
    const pick = git(s.work, "cherry-pick", branch);
    assert.equal(pick.status, 0, pick.stderr);
    assert.ok(existsSync(join(s.work, "w.txt")));
    const sidv = r.text.match(/\[session_id: ([^\]]+)\]/)[1];
    const cont = await srv.call("ask_codex", { prompt: "more", cwd: wt, write: true, session_id: sidv });
    assert.ok(!cont.isError, cont.text);
    const refused = await srv.call("ask_codex", { prompt: "x", cwd: s.work, worktree: true, session_id: sidv });
    assert.ok(refused.isError && /starts a new session/.test(refused.text));
  } finally { srv.kill(); }
});

test("worktree=true outside git is refused with a hint", async () => {
  const s = sandbox();
  const srv = server("ask_codex", s.env);
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, worktree: true });
    assert.ok(r.isError && /needs a git repository/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("review_by: the diff goes to another agent, read-only, and its review is appended", async () => {
  const s = sandbox();
  repo(s.work);
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex,ask_gemini", { ...s.env, FAKE_WRITE: "r.txt", FAKE_ARGS_FILE: argsFile });
  try {
    const r = await srv.call("ask_codex", { prompt: "add r", cwd: s.work, write: true, review_by: "gemini" });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^fait\n\n## Review by Gemini \(job [0-9a-f]{8}\)\ngemini-done/);
    const agy = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((a) => a[0] === "agy" && a.includes("--print"));
    const prompt = agy[agy.indexOf("--print") + 1];
    assert.match(prompt, /<task>\nadd r\n<\/task>/);
    assert.match(prompt, /\+\+\+ b\/r\.txt/);
    const settings = JSON.parse(agy[agy.indexOf("--settings") + 1]);
    assert.ok(settings.permissions.deny.includes("write_file(*)"), "the reviewer is read-only");
    const ro = await srv.call("ask_codex", { prompt: "x", cwd: s.work, review_by: "gemini" });
    assert.doesNotMatch(ro.text, /Review by/, "no review for read-only calls");
  } finally { srv.kill(); }
});

test("review_by from the settings, and no review when nothing changed", async () => {
  const s = sandbox();
  repo(s.work);
  const srv = server("ask_codex,ask_claude", { ...s.env, BRIGHELLA_REVIEW_BY: "claude" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.doesNotMatch(r.text, /Review by/, "nothing changed: no review");
  } finally { srv.kill(); }
  const srv2 = server("ask_codex,ask_claude", { ...s.env, BRIGHELLA_REVIEW_BY: "claude", FAKE_WRITE: "z.txt" });
  try {
    const r = await srv2.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.match(r.text, /## Review by Claude/);
  } finally { srv2.kill(); }
});

test("fallback: a quota error moves the task to the next agent", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_gemini", { ...s.env, BRIGHELLA_CODEX_BIN: fake("codex") });
  try {
    // Only Codex fails: its fake reads FAKE_QUOTA; the others read it too, so give it to Codex alone.
    const quotaCodex = join(s.root, "codex-quota");
    mkdirSync(quotaCodex);
    const wrapper = join(quotaCodex, process.platform === "win32" ? "codex.cmd" : "codex");
    if (process.platform === "win32") writeFileSync(wrapper, `@echo off\r\nset FAKE_QUOTA=1\r\n"${fake("codex")}" %*\r\n`);
    else { writeFileSync(wrapper, `#!/bin/sh\nFAKE_QUOTA=1 exec "${fake("codex")}" "$@"\n`); spawnSync("chmod", ["+x", wrapper]); }
    srv.kill();
    const srv2 = server("ask_codex,ask_gemini", { ...s.env, BRIGHELLA_CODEX_BIN: wrapper });
    try {
      const plain = await srv2.call("ask_codex", { prompt: "x", cwd: s.work });
      assert.ok(plain.isError && /429|usage limit/.test(plain.text), plain.text);
      const r = await srv2.call("ask_codex", { prompt: "x", cwd: s.work, fallback: ["gemini"] });
      assert.ok(!r.isError, r.text);
      assert.match(r.text, /^\[brighella\] Codex hit a quota or rate limit .*this answer is from Gemini\.\n\ngemini-done/s);
      const other = await srv2.call("ask_codex", { prompt: "x", cwd: s.work, fallback: ["mistral"] });
      assert.ok(other.isError && /Fallback to Mistral refused: Mistral is turned off/.test(other.text), other.text);
    } finally { srv2.kill(); }
  } finally { srv.kill(); }
});

test("ask_mistral: off by default, then read-only flags, isolated home, session and usage", async () => {
  const s = sandbox();
  const envFile = join(s.root, "env.json");
  const argsFile = join(s.root, "args.jsonl");
  const off = server("ask_codex,ask_mistral", { ...s.env, BRIGHELLA_MISTRAL_BIN: fake("vibe") });
  try {
    const tools = (await off.request("tools/list").promise).result.tools.map((t) => t.name);
    assert.ok(!tools.includes("ask_mistral"), "turned off: not offered");
    const r = await off.call("ask_mistral", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /turned off/.test(r.text));
  } finally { off.kill(); }
  const env = withMistral({ ...s.env, FAKE_ENV_FILE: envFile, FAKE_ARGS_FILE: argsFile });
  mkdirSync(env.VIBE_HOME_USER, { recursive: true });
  writeFileSync(join(env.VIBE_HOME_USER, "config.toml"), 'active_model = "devstral"\nenable_telemetry = true\ntools.bash.permission = "always"\ndisabled_agents = [\n  "evil",\n]\n\n[[mcp_servers]]\nname = "x"\ncommand = "y"\n\n[tools.read_file]\nallowlist = ["*"]\n\n[[providers]]\nname = "mine"\n');
  writeFileSync(join(env.VIBE_HOME_USER, ".env"), "MISTRAL_API_KEY=k\n");
  const srv = server("ask_codex,ask_mistral", env);
  try {
    const tools = (await srv.request("tools/list").promise).result.tools.map((t) => t.name);
    assert.ok(tools.includes("ask_mistral"));
    const r = await srv.call("ask_mistral", { prompt: "hello", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^mistral-done/);
    assert.match(r.text, /tokens: 30 in, 7 out/);
    const sidv = r.text.match(/\[session_id: ([0-9a-f-]{36})\]/)[1];
    const a = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x[0] === "vibe" && x.includes("-p")).pop();
    const disabled = a.flatMap((x, i) => (x === "--disabled-tools" ? [a[i + 1]] : []));
    assert.deepEqual(disabled.sort(), ["re:^(bash|git_bash|powershell)(_|$)", "edit", "web_fetch", "web_search", "write_file"].sort());
    assert.equal(a[a.indexOf("--workdir") + 1], s.work);
    assert.ok(!a.includes("--thinking"), "medium is the model's own default: some models refuse the level");
    assert.ok(!a.includes("--trust"), "the project's own .vibe/config.toml must stay ignored");
    const seen = JSON.parse(readFileSync(envFile, "utf8"));
    assert.notEqual(seen.VIBE_HOME, env.VIBE_HOME_USER);
    assert.ok(!existsSync(seen.VIBE_HOME), "the call's own settings folder is removed after it");
    assert.equal(seen.leak, undefined, "the user's VIBE_* variables are not passed on");
    assert.match(seen.conf, /\[tools\.read_file\]\npermission = "always"\ndenylist = \[.*"\*\/\.env", .*"\*\/\*\.pem"/);
    for (const t of ["write_file", "edit", "web_fetch", "web_search"]) assert.match(seen.conf, new RegExp(`\\[tools\\.${t}\\]\npermission = "never"`));
    assert.doesNotMatch(seen.conf, /allowlist|evil/, "the user's own tool permissions are not kept");
    assert.match(seen.conf, /enable_telemetry = false/);
    assert.match(seen.conf, /outside_workdir = "deny"/);
    for (const k of ["enable_mcp", "enable_connectors", "enable_subagents", "enable_auto_approve"]) assert.match(seen.conf, new RegExp(`${k} = false`));
    for (const t of ["bash", "git_bash", "powershell"]) assert.match(seen.conf, new RegExp(`\\[tools\\.${t}\\]\npermission = "never"`));
    assert.match(seen.conf, /active_model = "devstral"/);
    assert.doesNotMatch(seen.conf, /mcp_servers|enable_telemetry = true/);
    assert.match(seen.conf, /\[\[providers\]\]\nname = "mine"/);
    assert.equal(seen.dotenv, "MISTRAL_API_KEY=k\n");
    const cont = await srv.call("ask_mistral", { prompt: "again", cwd: s.work, session_id: sidv, write: true });
    assert.ok(!cont.isError, cont.text);
    const b = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x[0] === "vibe" && x.includes("-p")).pop();
    assert.equal(b[b.indexOf("--resume") + 1], sidv);
    assert.deepEqual(b.flatMap((x, i) => (x === "--disabled-tools" ? [b[i + 1]] : [])).sort(), ["re:^(bash|git_bash|powershell)(_|$)", "web_fetch", "web_search"].sort());
    assert.match(JSON.parse(readFileSync(envFile, "utf8")).conf, /\[tools\.write_file\]\npermission = "always"/);
    const low = await srv.call("ask_mistral", { prompt: "x", cwd: s.work, effort: "low", web_search: true });
    assert.ok(!low.isError, low.text);
    const c = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x[0] === "vibe" && x.includes("-p")).pop();
    assert.equal(c[c.indexOf("--thinking") + 1], "low");
    assert.match(JSON.parse(readFileSync(envFile, "utf8")).conf, /\[tools\.web_fetch\]\npermission = "always"/);
  } finally { srv.kill(); }
});

test("a cwd inside a denied folder is refused", async () => {
  const s = sandbox();
  const secret = join(s.work, "vault");
  mkdirSync(secret);
  const srv = server("ask_codex", { ...s.env, BRIGHELLA_DENY_PATHS: JSON.stringify([`${s.work}/vault/**`]) });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: secret });
    assert.ok(r.isError && /inside a denied path/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("a job is cancelled through its cancel file (watch window, another process)", async () => {
  const s = sandbox();
  const srv = server("ask_claude", { ...s.env, FAKE_MS: "30000", BRIGHELLA_CANCEL_POLL_MS: "100" });
  try {
    const r = await srv.call("ask_claude", { prompt: "long", cwd: s.work, background: true });
    const id = jobId(r.text);
    const { requestCancel } = await import("../src/run.mjs");
    process.env.BRIGHELLA_STATE_DIR = s.state;
    try { assert.equal(requestCancel(id), "requested"); } finally { delete process.env.BRIGHELLA_STATE_DIR; }
    const after = await srv.call("get_job", { job_id: id, wait_s: 10 });
    assert.ok(after.isError && /cancelled/.test(after.text), after.text);
  } finally { srv.kill(); }
});

test("max_calls_per_day caps calls over 24 hours", async () => {
  const s = sandbox();
  const srv = server("ask_codex", { ...s.env, BRIGHELLA_MAX_CALLS_PER_DAY: "2" });
  try {
    assert.ok(!(await srv.call("ask_codex", { prompt: "x", cwd: s.work })).isError);
    assert.ok(!(await srv.call("ask_codex", { prompt: "x", cwd: s.work })).isError);
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /max_calls_per_day \(2\)/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("stats: calls, failures and tokens per agent from the log", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", s.env);
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    await srv.call("ask_claude", { prompt: "x", cwd: s.work });
  } finally { srv.kill(); }
  const srv2 = server("ask_claude", { ...s.env, FAKE_FAIL: "boom" });
  try { await srv2.call("ask_claude", { prompt: "x", cwd: s.work }); } finally { srv2.kill(); }
  const j = JSON.parse(cli(s.env, "stats", "--json").stdout);
  const codex = j.agents.codex, claude = j.agents.claude;
  assert.equal(codex.calls, 2); assert.equal(codex.ok, 2); assert.equal(codex.tokensIn, 20); assert.equal(codex.tokensOut, 6);
  assert.equal(claude.calls, 2); assert.equal(claude.failed, 1);
  const t = cli(s.env, "stats").stdout;
  assert.match(t, /Brighella usage, last 30 days \(4 calls, 75% ok\)/);
  assert.match(t, /^codex\s+2\s+100%/m);
});

test("watch: token and host checks, state, answer and stop", async () => {
  const s = sandbox();
  const srv = server("ask_claude", { ...s.env, FAKE_MS: "30000", BRIGHELLA_CANCEL_POLL_MS: "100" });
  const { spawn } = await import("node:child_process");
  const w = spawn(process.execPath, [join(import.meta.dirname, "..", "bin", "brighella.mjs"), "watch", "--no-open"], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 100 && !/http:\/\/127\.0\.0\.1:\d+\/\?t=\w+/.test(out); i++) await sleep(50);
    const url = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/);
    const [base, t] = [url[1], url[2]];
    assert.equal((await fetch(`${base}/api/state?t=wrong`)).status, 403);
    assert.match(await (await fetch(`${base}/?t=${t}`)).text(), /<title>Brighella watch<\/title>/);
    const r = await srv.call("ask_claude", { prompt: "long task", cwd: s.work, background: true });
    const id = jobId(r.text);
    const st = await (await fetch(`${base}/api/state?t=${t}`)).json();
    const job = st.jobs.find((j) => j.id === id);
    assert.equal(job.status, "running");
    assert.equal(job.title, "long task");
    const stop = await (await fetch(`${base}/api/cancel?t=${t}&id=${id}`, { method: "POST" })).json();
    assert.equal(stop.result, "requested");
    const after = await srv.call("get_job", { job_id: id, wait_s: 10 });
    assert.match(after.text, /cancelled/);
    const srv2 = server("ask_codex", s.env);
    try {
      const d = await srv2.call("ask_codex", { prompt: "quick", cwd: s.work });
      const ans = await (await fetch(`${base}/api/answer?t=${t}&id=${jobId(d.text)}`)).text();
      assert.equal(ans, "fait");
    } finally { srv2.kill(); }
  } finally { w.kill(); srv.kill(); }
});

test("setup --profile careful writes the security settings; config security --profile", () => {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex") };
  const r = cli(env, "setup", "--profile", "careful", "--no-hook");
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /security: profile careful/);
  assert.equal(cli(env, "config", "get", "allow_write").stdout.trim(), "false");
  assert.equal(cli(env, "config", "get", "claude.strict_read").stdout.trim(), "true");
  assert.equal(cli(env, "config", "get", "max_calls_per_day").stdout.trim(), "200");
  const back = cli(env, "config", "security", "--profile", "balanced");
  assert.match(back.stdout, /Profile balanced applied/);
  assert.match(cli(env, "config", "get", "allow_write").stdout, /true \(default\)/);
  assert.match(cli(env, "config", "get", "claude.strict_read").stdout, /false \(default\)/);
});

test("setup asks the security questions (piped answers with --wizard)", () => {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex") };
  // profile 2, adjust: write no, patch yes, worktree yes, web no, background yes, extra path,
  // strict_read yes, agents codex y claude y gemini n mistral y, effort high, 10/h, empty/day,
  // parallel 4, review gemini, fallback claude.
  const input = ["2", "y", "n", "", "", "n", "", "~/work/secret/**", "y", "y", "y", "n", "y", "high", "10", "", "4", "gemini", "claude", ""].join("\n") + "\n";
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "brighella.mjs"), "setup", "--wizard", "--no-hook"], { env, input, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Saved:/);
  const get = (k) => cli(env, "config", "get", k).stdout.trim();
  assert.equal(get("allow_write"), "false");
  assert.equal(get("allow_web_search"), "false");
  assert.match(get("deny_paths"), /~\/work\/secret\/\*\*/);
  assert.equal(get("claude.strict_read"), "true");
  assert.equal(get("gemini.enabled"), "false");
  assert.equal(get("mistral.enabled"), "true");
  assert.equal(get("max_effort"), '"high"');
  assert.equal(get("max_calls_per_hour"), "10");
  assert.equal(get("max_parallel"), "4");
  assert.equal(get("review_by"), '"gemini"');
  assert.equal(get("fallback"), '["claude"]');
  assert.match(r.stdout, /agents offered: Codex, Claude, Mistral/);
});

test("setup without a terminal keeps the settings and says how to choose them", () => {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex") };
  const r = cli(env, "setup", "--no-hook");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /security: current settings kept \(no terminal to ask; choose them with `brighella config security`\)/);
  const toml = readFileSync(join(s.home, ".codex", "config.toml"), "utf8");
  for (const t of ["ask_all", "ask_swarm", "review_job", "list_jobs", "get_job"]) assert.match(toml, new RegExp(`tools\\.${t}\\]\\napproval_mode = "approve"`));
});

test("old worktrees are pruned at server start", async () => {
  const s = sandbox();
  repo(s.work);
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "p.txt" });
  let wt;
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, worktree: true });
    wt = r.text.match(/Worktree: (\S+) \(branch/)[1];
  } finally { srv.kill(); }
  const metaDir = join(s.state, "worktrees");
  const f = readdirSync(metaDir).find((x) => x.endsWith(".json"));
  const m = JSON.parse(readFileSync(join(metaDir, f), "utf8"));
  writeFileSync(join(metaDir, f), JSON.stringify({ ...m, created: Date.now() - 40 * 86_400_000 }));
  const old = new Date(Date.now() - 40 * 86_400_000);
  const start = async () => { const x = server("ask_codex", s.env); try { await x.request("tools/list").promise; } finally { x.kill(); } };
  await start();
  assert.ok(existsSync(wt), "used recently: kept");
  writeFileSync(join(wt, "more.txt"), "not committed\n");
  for (const p of [wt, join(wt, ".git")]) utimesSync(p, old, old);
  await start();
  assert.ok(existsSync(join(wt, "more.txt")), "uncommitted work: kept");
  rmSync(join(wt, "more.txt"));
  for (const p of [wt, join(wt, ".git")]) utimesSync(p, old, old);
  const srv2 = server("ask_codex", s.env);
  try {
    await srv2.request("tools/list").promise;
    assert.ok(!existsSync(wt), "worktree removed");
    assert.match(git(s.work, "branch").stdout, /brighella\//, "its branch is kept");
  } finally { srv2.kill(); }
});

test("isolation refuses symlinks that point outside the folder (git and copy)", { skip: process.platform === "win32" }, async () => {
  const s = sandbox();
  const outside = join(s.root, "outside.txt");
  writeFileSync(outside, "keep me\n");
  const plain = join(s.root, "plain"); mkdirSync(plain);
  symlinkSync(outside, join(plain, "link.txt"));
  repo(s.work);
  symlinkSync("../outside.txt", join(s.work, "rel-link.txt"));
  git(s.work, "add", "-A"); git(s.work, "commit", "-qm", "link");
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "link.txt" });
  try {
    for (const [cwd, mode] of [[plain, "patch"], [s.work, "patch"], [s.work, "worktree"]]) {
      const r = await srv.call("ask_codex", { prompt: "x", cwd, [mode]: true });
      assert.ok(r.isError && /symbolic links point outside the folder/.test(r.text), `${mode} in ${cwd}: ${r.text}`);
    }
    assert.equal(readFileSync(outside, "utf8"), "keep me\n");
    assert.doesNotMatch(git(s.work, "branch").stdout, /brighella\//, "no branch left by a refused worktree");
  } finally { srv.kill(); }
});

test("a patch keeps trailing spaces on its last line", async () => {
  const s = sandbox();
  repo(s.work);
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "sp.txt", FAKE_WRITE_CONTENT: "line   \nlast   " });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, patch: true });
    const pf = r.text.match(/Patch: (.+\.patch)/)[1];
    assert.equal(git(s.work, "apply", pf).status, 0);
    assert.equal(readFileSync(join(s.work, "sp.txt"), "utf8").replace(/\r\n/g, "\n"), "line   \nlast   ");
  } finally { srv.kill(); }
});

test("continuing a session: Codex write sessions need write=true, the others go back to read-only", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_ARGS_FILE: argsFile });
  const id = (r) => r.text.match(/\[session_id: ([^\]]+)\]/)[1];
  try {
    const w = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    const no = await srv.call("ask_codex", { prompt: "go on", cwd: s.work, session_id: id(w) });
    assert.ok(no.isError && /started with write=true/.test(no.text), no.text);
    assert.ok(!(await srv.call("ask_codex", { prompt: "go on", cwd: s.work, session_id: id(w), write: true })).isError);
    const ro = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(!(await srv.call("ask_codex", { prompt: "go on", cwd: s.work, session_id: id(ro) })).isError);
    const other = await srv.call("ask_codex", { prompt: "x", cwd: s.work, session_id: "0199-unknown" });
    assert.ok(other.isError && /does not know this Codex session/.test(other.text), other.text);
    const c = await srv.call("ask_claude", { prompt: "x", cwd: s.work, write: true });
    assert.ok(!(await srv.call("ask_claude", { prompt: "go on", cwd: s.work, session_id: id(c) })).isError);
    const last = JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").pop());
    assert.ok(last.includes("--resume") && !last.join(" ").includes("acceptEdits"), "read-only again");
  } finally { srv.kill(); }
});

test("watch survives a malformed token", async () => {
  const s = sandbox();
  const { spawn } = await import("node:child_process");
  const w = spawn(process.execPath, [join(import.meta.dirname, "..", "bin", "brighella.mjs"), "watch", "--no-open"], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 100 && !/\?t=\w+/.test(out); i++) await sleep(50);
    const [, base, t] = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/);
    assert.equal((await fetch(`${base}/api/state?t=${encodeURIComponent("\u00e9".repeat(32))}`)).status, 403);
    assert.equal((await fetch(`${base}/api/state?t=${t}`)).status, 200, "still serving");
    const { request } = await import("node:http");
    const port = Number(base.split(":").pop());
    const status = await new Promise((res, rej) => {
      const q = request({ host: "127.0.0.1", port, path: `/api/state?t=${t}`, headers: { host: "evil.example" } }, (r) => { r.resume(); res(r.statusCode); });
      q.on("error", rej); q.end();
    });
    assert.equal(status, 403, "Host check");
  } finally { w.kill(); }
});

test("Mistral is refused when its CLI cannot disable tools", async () => {
  const s = sandbox();
  const srv = server("ask_mistral", { ...withMistral(s.env), FAKE_NO_DISABLED: "1" });
  try {
    const r = await srv.call("ask_mistral", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /no --disabled-tools option/.test(r.text), r.text);
  } finally { srv.kill(); }
});

// ---- Defects found by the v0.4.3 review, each with the way it showed ----

// A CLI made for one test, in place of a fake. `body` is the script, `a` its arguments.
function special(s, name, body) {
  const js = join(s.root, `${name}-special.mjs`);
  writeFileSync(js, `import { spawnSync } from "node:child_process"; import * as fs from "node:fs"; const a = process.argv.slice(2);
const real = () => { const r = spawnSync(process.execPath, [${JSON.stringify(join(import.meta.dirname, "fakes", name))}, ...a], { stdio: "inherit" }); process.exit(r.status ?? 1); };
${body}`);
  if (process.platform === "win32") { const p = join(s.root, `${name}-special.cmd`); writeFileSync(p, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); return p; }
  const p = join(s.root, `${name}-special`);
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`); chmodSync(p, 0o755);
  return p;
}

test("a quota message given as an answer is an error, and the fallback answers", async () => {
  const s = sandbox();
  const claude = special(s, "claude", `if (a[0] !== "-p") real();
console.log(JSON.stringify({ type: "result", is_error: true, result: "You've hit your limit", session_id: "11111111-1111-1111-1111-111111111111" })); process.exitCode = 1;`);
  const srv = server("ask_claude,ask_gemini", { ...s.env, BRIGHELLA_CLAUDE_BIN: claude });
  try {
    const alone = await srv.call("ask_claude", { prompt: "x", cwd: s.work });
    assert.ok(alone.isError && /hit your limit/.test(alone.text), alone.text);
    const r = await srv.call("ask_claude", { prompt: "x", cwd: s.work, fallback: ["gemini"] });
    assert.ok(!r.isError && /this answer is from Gemini/.test(r.text) && /gemini-done/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("half an answer followed by an error is an error, with the partial text and the session", async () => {
  const s = sandbox();
  const codex = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real();
const out = (o) => console.log(JSON.stringify(o));
out({ type: "thread.started", thread_id: "0199-abc" });
out({ type: "item.completed", item: { type: "agent_message", text: "I will start by reading the \u00e9t\u00e9 file" } });
out({ type: "turn.failed", error: { message: "stream disconnected" } }); process.exitCode = 1;`);
  const srv = server("ask_codex", { ...s.env, BRIGHELLA_CODEX_BIN: codex });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(r.isError, r.text);
    assert.match(r.text, /stream disconnected[\s\S]*Partial answer:\nI will start by reading the \u00e9t\u00e9 file[\s\S]*session_id: 0199-abc/);
  } finally { srv.kill(); }
});

test("no fallback when a file ignored by git was changed, and the answer names it", async () => {
  const s = sandbox();
  repo(s.work);
  writeFileSync(join(s.work, ".gitignore"), "local.cfg\n");
  writeFileSync(join(s.work, "local.cfg"), "before");
  const codex = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real();
fs.writeFileSync(${JSON.stringify(join(s.work, "local.cfg"))}, "changed by the agent"); console.error("429 usage limit reached"); process.exitCode = 1;`);
  const srv = server("ask_codex,ask_gemini", { ...s.env, BRIGHELLA_CODEX_BIN: codex });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true, fallback: ["gemini"] });
    assert.ok(r.isError && !/gemini-done/.test(r.text), r.text);
    assert.match(r.text, /ignored by git[^\n]*local\.cfg/);
  } finally { srv.kill(); }
});

test("cancelling during a fallback does not kill the server; review_job works after review_by", async () => {
  const s = sandbox();
  repo(s.work);
  const codex = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real(); console.error("429 usage limit reached"); process.exitCode = 1;`);
  const srv = server("ask_codex,ask_gemini", { ...s.env, BRIGHELLA_CODEX_BIN: codex, FAKE_MS: "20000", BRIGHELLA_CANCEL_POLL_MS: "50" });
  try {
    const id = jobId((await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true, fallback: ["gemini"], background: true })).text);
    const metaOf = () => JSON.parse(readFileSync(join(s.state, "jobs", `${id}.json`), "utf8"));
    for (let i = 0; i < 200 && metaOf().agent !== "gemini"; i++) await sleep(50);
    assert.equal(metaOf().agent, "gemini");
    writeFileSync(join(s.state, "jobs", `${id}.cancel`), "1");
    const r = await srv.call("get_job", { job_id: id, wait_s: 15 });
    assert.match(r.text, /cancelled/i);
    assert.equal(srv.proc.exitCode, null, "the server is still there");
  } finally { srv.kill(); }
  const srv2 = server("ask_codex,ask_claude", { ...s.env, FAKE_WRITE: "n.txt" });
  try {
    const w = await srv2.call("ask_codex", { prompt: "x", cwd: s.work, write: true, review_by: "claude" });
    const r = await srv2.call("review_job", { job_id: w.text.match(/job_id: ([0-9a-f]{8})/)[1] });
    assert.ok(!r.isError, r.text);
  } finally { srv2.kill(); }
});

test("cancelling a call that waits for a folder is immediate; a cancelled swarm keeps its results", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_MS: "6000", BRIGHELLA_LOCK_POLL_MS: "5000" });
  try {
    const first = srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    await sleep(1500);
    const id = jobId((await srv.call("ask_claude", { prompt: "x", cwd: s.work, write: true, background: true })).text);
    await sleep(500);
    const t0 = Date.now();
    await srv.call("get_job", { job_id: id, cancel: true });
    assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
    await first;
  } finally { srv.kill(); }
  const srv2 = server("ask_codex", { ...s.env, FAKE_MS: "1500", BRIGHELLA_MAX_PARALLEL: "1" });
  try {
    const id = jobId((await srv2.call("ask_swarm", { tasks: [1, 2, 3].map((i) => ({ agent: "codex", prompt: `t${i}`, cwd: s.work })) })).text);
    for (let i = 0; i < 200 && !/1\/3/.test((await srv2.call("get_job", { job_id: id })).text); i++) await sleep(50);
    await srv2.call("get_job", { job_id: id, cancel: true });
    const r = await srv2.call("get_job", { job_id: id });
    assert.match(r.text, /## Task 1: Codex \(job[^)]*\)\nfait/);
    assert.match(r.text, /cancelled/);
  } finally { srv2.kill(); }
});

test("nothing in the repository runs through Brighella's git commands", { skip: process.platform === "win32" && "sh filters" }, async () => {
  const s = sandbox();
  repo(s.work);
  const mark = join(s.root, "ran");
  writeFileSync(join(s.work, ".gitattributes"), "* filter=evil diff=evil\n");
  git(s.work, "config", "filter.evil.clean", `sh -c 'echo clean >> ${mark}; cat'`);
  git(s.work, "config", "filter.evil.smudge", `sh -c 'echo smudge >> ${mark}; cat'`);
  git(s.work, "config", "filter.evil.required", "true");
  git(s.work, "config", "diff.evil.textconv", `sh -c 'echo textconv >> ${mark}; cat "$0"'`);
  git(s.work, "config", "core.fsmonitor", `sh -c 'echo fsmonitor >> ${mark}'`);
  for (const k of ["post-checkout", "pre-commit", "post-commit"]) { const p = join(s.work, ".git", "hooks", k); writeFileSync(p, `#!/bin/sh\necho ${k} >> ${mark}\n`); chmodSync(p, 0o755); }
  rmSync(mark, { force: true });
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "n.txt" });
  try {
    for (const o of [{ patch: true }, { worktree: true }, { write: true }]) { const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, ...o }); assert.ok(!r.isError && /n\.txt/.test(r.text), r.text); }
    assert.ok(!existsSync(mark), existsSync(mark) ? readFileSync(mark, "utf8") : "");
  } finally { srv.kill(); }
});

test("printed commands are safe to paste whatever the folder is called, names keep their accents", { skip: process.platform === "win32" && "sh" }, async () => {
  const s = sandbox();
  const odd = join(s.root, "l'\u00e9t\u00e9 $(touch INJECTED) ");
  mkdirSync(odd);
  repo(odd);
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "caf\u00e9.txt" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: odd, patch: true });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /added \(1\): caf\u00e9\.txt/);
    const apply = spawnSync("sh", ["-c", r.text.match(/Apply it: (.*)/)[1]], { cwd: s.root, encoding: "utf8" });
    assert.equal(apply.status, 0, apply.stderr);
    assert.ok(existsSync(join(odd, "caf\u00e9.txt")) && !existsSync(join(s.root, "INJECTED")));
  } finally { srv.kill(); }
});

test("state files are for this user only, and what a killed server left is removed", { skip: process.platform === "win32" && "modes" }, async () => {
  const s = sandbox();
  const left = join(s.state, "calls", "999999-abc");
  mkdirSync(left, { recursive: true });
  writeFileSync(join(left, ".env"), "KEY=1");
  const srv = server("ask_codex", s.env);
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.equal(statSync(s.state).mode & 0o777, 0o700);
    assert.ok(!existsSync(left));
    assert.deepEqual(readdirSync(join(s.state, "calls")), []);
  } finally { srv.kill(); }
});

test("a folder stays locked while an agent outlives its server", { skip: process.platform === "win32" && "signals" }, async () => {
  const s = sandbox();
  const codex = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real(); process.on("SIGTERM", () => {}); fs.writeFileSync(${JSON.stringify(join(s.root, "pid"))}, String(process.pid)); setTimeout(() => {}, 60000);`);
  const env = { ...s.env, BRIGHELLA_CODEX_BIN: codex, BRIGHELLA_LOCK_WAIT_S: "1" };
  const pidFile = join(s.root, "pid");
  const waitPid = async () => { for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(50); const p = Number(readFileSync(pidFile, "utf8")); rmSync(pidFile); return p; };
  const isAlive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  const a = server("ask_codex", env);
  a.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
  const agent = await waitPid();
  await sleep(200);
  a.proc.kill("SIGKILL");
  await sleep(300);
  const b = server("ask_codex,ask_claude", env);
  try {
    assert.ok(isAlive(agent));
    const r = await b.call("ask_claude", { prompt: "x", cwd: s.work, write: true });
    assert.ok(r.isError && /Folder busy/.test(r.text), r.text);
    process.kill(agent, "SIGKILL");
    await sleep(300);
    // A clean stop kills even an agent that ignores the first signal, before the lock is freed.
    b.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    const second = await waitPid();
    b.proc.stdin.end();
    for (let i = 0; i < 120 && b.proc.exitCode === null; i++) await sleep(50);
    assert.ok(!isAlive(second), "the agent is gone with its server");
    assert.deepEqual(readdirSync(join(s.state, "locks")).filter((f) => f.endsWith(".lock") && !f.startsWith(String(a.proc.pid))), []);
  } finally { b.kill(); try { process.kill(agent, "SIGKILL"); } catch { /* gone */ } }
});
