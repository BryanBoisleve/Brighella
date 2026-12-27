import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, sleep, alive, jobId } from "./helpers.mjs";

const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

for (const expose of ["ask_codex", "ask_claude", "ask_gemini"]) {
  test(`${expose}: checkpoint in a git repo lists changes and can undo`, async () => {
    const s = sandbox();
    git(s.work, "init", "-q");
    writeFileSync(join(s.work, "a.txt"), "one\n");
    git(s.work, "add", "-A"); git(s.work, "commit", "-qm", "init");
    writeFileSync(join(s.work, "a.txt"), "two\n"); // uncommitted change: must be in the checkpoint
    const indexBefore = readFileSync(join(s.work, ".git", "index"));
    const srv = server(expose, { ...s.env, FAKE_WRITE: "new.txt" });
    try {
      const r = await srv.call(expose, { prompt: "x", cwd: s.work, write: true });
      assert.ok(!r.isError, r.text);
      assert.match(r.text, /Files changed: 1\nadded \(1\): new\.txt/);
      assert.deepEqual(readFileSync(join(s.work, ".git", "index")), indexBefore, "the user's index is untouched");
      const undo = r.text.match(/Undo: (.+?)  \(then/)[1];
      writeFileSync(join(s.work, "a.txt"), "changed later\n");
      spawnSync(undo, { shell: true, encoding: "utf8" });
      // git may write CRLF on Windows (core.autocrlf): compare the content, not the line endings.
      assert.equal(readFileSync(join(s.work, "a.txt"), "utf8").replace(/\r\n/g, "\n"), "two\n", "undo restores the state before the call");
      assert.match(git(s.work, "for-each-ref", "refs/brighella").stdout, /refs\/brighella\//);
    } finally { srv.kill(); }
  });
}

test("checkpoint outside git: scan of the folder", async () => {
  const s = sandbox();
  writeFileSync(join(s.work, "keep.txt"), "k");
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "made.txt" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.match(r.text, /added \(1\): made\.txt/);
    assert.match(r.text, /No git repo: no automatic undo/);
  } finally { srv.kill(); }
});

test("read-only calls take no checkpoint and report no changes", async () => {
  const s = sandbox();
  const srv = server("ask_codex", s.env);
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.doesNotMatch(r.text, /Files changed/);
  } finally { srv.kill(); }
});

for (const expose of ["ask_codex", "ask_claude", "ask_gemini"]) {
  test(`${expose}: cancellation kills the agent and its children and frees the lock`, async () => {
    const s = sandbox();
    const pidFile = join(s.root, "child.pid");
    const srv = server(expose, { ...s.env, FAKE_MS: "60000", FAKE_CHILD_PID_FILE: pidFile });
    try {
      const call = srv.call(expose, { prompt: "x", cwd: s.work, write: true });
      for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(50);
      const child = Number(readFileSync(pidFile, "utf8"));
      assert.ok(alive(child));
      const t0 = Date.now();
      srv.notify("notifications/cancelled", { requestId: call.id, reason: "test" });
      for (let i = 0; i < 120 && alive(child); i++) await sleep(50);
      assert.ok(!alive(child), "the agent's child process is gone");
      for (let i = 0; i < 40 && readdirSync(join(s.state, "locks")).some((f) => f.endsWith(".lock")); i++) await sleep(50);
      assert.deepEqual(readdirSync(join(s.state, "locks")).filter((f) => f.endsWith(".lock")), []);
      assert.ok(Date.now() - t0 < 6000);
      const r = await Promise.race([call, sleep(800).then(() => "no-response")]);
      assert.equal(r, "no-response", "no response is sent for a cancelled request");
    } finally { srv.kill(); }
  });
}

test("background job and get_job (wait, result, cancel)", async () => {
  const s = sandbox();
  const srv = server("ask_claude", { ...s.env, FAKE_MS: "3000" });
  try {
    const started = await srv.call("ask_claude", { prompt: "x", cwd: s.work, background: true });
    assert.ok(!started.isError && started.ms < 2500, `${started.ms} ms: ${started.text}`);
    const id = jobId(started.text);
    const running = await srv.call("get_job", { job_id: id });
    assert.match(running.text, /still running/);
    const done = await srv.call("get_job", { job_id: id, wait_s: 30 });
    assert.match(done.text, /^done/);
    const again = await srv.call("get_job", { job_id: id });
    assert.match(again.text, /^done/);

    const long = await srv.call("ask_claude", { prompt: "x", cwd: s.work, background: true }, undefined);
    const lid = jobId(long.text);
    const c = await srv.call("get_job", { job_id: lid, cancel: true });
    assert.match(c.text, /cancelled/);
    const after = await srv.call("get_job", { job_id: lid });
    assert.ok(after.isError && /cancelled/.test(after.text), after.text);
  } finally { srv.kill(); }
});

test("long answers are paged with get_job offset", async () => {
  const s = sandbox();
  const srv = server("ask_codex", { ...s.env, FAKE_OUT_CHARS: "2500", BRIGHELLA_OUTPUT_MAX_CHARS: "1000" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.match(r.text, /^x{1000}\n\n\[Answer truncated: characters 0-1000 of 2500/);
    const id = jobId(r.text);
    const p2 = await srv.call("get_job", { job_id: id, offset: 1000 });
    assert.match(p2.text, /^x{1000}\n\n\[Answer truncated: characters 1000-2000 of 2500/);
    const p3 = await srv.call("get_job", { job_id: id, offset: 2000 });
    assert.match(p3.text, /^x{500}\n\n---/);
  } finally { srv.kill(); }
});

test("progress notifications are relayed when the client asks", async () => {
  const s = sandbox();
  const srv = server("ask_codex", s.env);
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work }, { progressToken: "tok" });
    assert.ok(srv.progress.some((p) => p.progressToken === "tok" && /running: ls -la/.test(p.message)), JSON.stringify(srv.progress));
    const g = server("ask_gemini", { ...s.env, FAKE_MS: "700" });
    try {
      await g.call("ask_gemini", { prompt: "x", cwd: s.work }, { progressToken: "t2" });
      assert.ok(g.progress.some((p) => /^Gemini: gemini-done/.test(p.message)), JSON.stringify(g.progress));
    } finally { g.kill(); }
  } finally { srv.kill(); }
});

test("Claude agent: tools, permissions and deny rules follow the call and the settings", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_claude", { ...s.env, FAKE_ARGS_FILE: argsFile });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["-p"')).pop());
  const val = (a, f) => a[a.indexOf(f) + 1];
  try {
    await srv.call("ask_claude", { prompt: "x", cwd: s.work });
    let a = last();
    assert.equal(val(a, "--tools"), "Read,Grep,Glob");
    assert.equal(val(a, "--permission-mode"), "manual");
    assert.equal(val(a, "--permission-prompts"), "none");
    assert.ok(a.includes("--strict-mcp-config"));
    assert.match(val(a, "--settings"), /Read\(~\/\.ssh\/\*\*\)/);

    await srv.call("ask_claude", { prompt: "x", cwd: s.work, write: true, web_search: true, model: "sonnet" });
    a = last();
    assert.equal(val(a, "--tools"), "Read,Grep,Glob,Edit,Write,NotebookEdit,WebSearch,WebFetch");
    assert.equal(val(a, "--permission-mode"), "acceptEdits");
    assert.equal(val(a, "--model"), "sonnet");
    assert.ok(!val(a, "--allowed-tools").includes("Edit"), "edits are never pre-allowed outside cwd");
  } finally { srv.kill(); }
});

test("Codex agent: permission profile denies sensitive paths", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex", { ...s.env, FAKE_ARGS_FILE: argsFile });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["exec"') && !l.includes("--help")).pop());
  const cs = (a) => a.filter((_, i) => a[i - 1] === "-c");
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    let a = last();
    assert.ok(!a.includes("-s"), "the profile replaces -s");
    assert.ok(cs(a).includes('default_permissions="brighella"'));
    assert.ok(cs(a).includes('permissions.brighella.extends=":read-only"'));
    const fsArg = cs(a).find((x) => x.startsWith("permissions.brighella.filesystem="));
    assert.match(fsArg, /"~\/\.ssh"="deny"/);
    assert.match(fsArg, /":project_roots"=\{"\*\*\/\.env"="deny"/);
    await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.ok(cs(last()).includes('permissions.brighella.extends=":workspace"'));
  } finally { srv.kill(); }
});

test("Codex agent: strict_read denies the disk and allows the project", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex", { ...s.env, FAKE_ARGS_FILE: argsFile, BRIGHELLA_CODEX_STRICT_READ: "true" });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["exec"') && !l.includes("--help")).pop());
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    let fsArg = last().find((x) => x.startsWith("permissions.brighella.filesystem="));
    assert.match(fsArg, /":root"="deny"/);
    assert.match(fsArg, /":minimal"="read"/);
    assert.match(fsArg, /":project_roots"=\{"\."="read", "\*\*\/\.env"="deny"/);
    await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    fsArg = last().find((x) => x.startsWith("permissions.brighella.filesystem="));
    assert.match(fsArg, /":project_roots"=\{"\."="write"/);
  } finally { srv.kill(); }
});

test("Codex agent without permission profiles falls back to -s", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex", { ...s.env, FAKE_ARGS_FILE: argsFile, FAKE_NO_PROFILES: "1" });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["exec"') && !l.includes("--help")).pop());
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    let a = last();
    assert.equal(a[a.indexOf("-s") + 1], "read-only");
    assert.ok(!a.some((x) => x.startsWith("default_permissions")));
    await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    a = last();
    assert.equal(a[a.indexOf("-s") + 1], "workspace-write");
    assert.ok(a.includes("sandbox_workspace_write.network_access=false"));
  } finally { srv.kill(); }
});

test("Codex agent: sandbox and options", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex", { ...s.env, FAKE_ARGS_FILE: argsFile });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["exec"') && !l.includes("--help")).pop());
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    let a = last();
    assert.ok(a.includes("--no-subagents"));
    assert.equal(a[a.indexOf("--web-search") + 1], "disabled");
    await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true, web_search: true, subagents: true });
    a = last();
    assert.ok(a.includes("--subagents"));
    assert.equal(a[a.indexOf("--web-search") + 1], "live");
  } finally { srv.kill(); }
});

test("agent failure gives the end of its error output", async () => {
  const s = sandbox();
  const srv = server("ask_codex", { ...s.env, FAKE_FAIL: "boom" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /Codex failed \(exit 3\): fake failure: boom/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("rate limit across conversations", async () => {
  const s = sandbox();
  const env = { ...s.env, BRIGHELLA_MAX_CALLS_PER_HOUR: "2", FAKE_MS: "10" };
  const A = server("ask_codex", env), B = server("ask_codex", env);
  try {
    assert.ok(!(await A.call("ask_codex", { prompt: "x", cwd: s.work })).isError);
    assert.ok(!(await B.call("ask_codex", { prompt: "x", cwd: s.work })).isError);
    const r = await A.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /max_calls_per_hour \(2\)/.test(r.text), r.text);
  } finally { A.kill(); B.kill(); }
});

test("missing agent binary gives a clear message", async () => {
  const s = sandbox();
  const srv = server("ask_codex", { ...s.env, BRIGHELLA_CODEX_BIN: "", PATH: "/nonexistent" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /codex not found/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("stdin closing stops running agents", async () => {
  const s = sandbox();
  mkdirSync(s.state, { recursive: true });
  const pidFile = join(s.root, "child.pid");
  const srv = server("ask_codex", { ...s.env, FAKE_MS: "60000", FAKE_CHILD_PID_FILE: pidFile });
  srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
  for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(50);
  const child = Number(readFileSync(pidFile, "utf8"));
  srv.proc.stdin.end();
  for (let i = 0; i < 120 && alive(child); i++) await sleep(50);
  assert.ok(!alive(child));
  srv.kill();
});

test("Gemini agent: session settings follow the call (read-only, write, web, deny_paths)", async () => {
  const s = sandbox();
  mkdirSync(join(s.work, "app"), { recursive: true });
  writeFileSync(join(s.work, "app", ".env"), "X=1");
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_gemini", { ...s.env, FAKE_ARGS_FILE: argsFile });
  const last = () => JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.includes('"--print"')).pop()).slice(1);
  const settings = (a) => JSON.parse(a[a.indexOf("--settings") + 1]);
  try {
    await srv.call("ask_gemini", { prompt: "x", cwd: s.work });
    let a = last(), st = settings(a);
    assert.equal(st.agentMode, "");
    assert.ok(st.permissions.deny.includes("write_file(*)") && st.permissions.deny.includes("command(*)") && st.permissions.deny.includes("mcp(*)"));
    assert.ok(st.permissions.deny.includes("read_url(*)"), "no web by default");
    assert.ok(st.permissions.deny.includes(`read_file(${join(s.work, "app", ".env")})`), "a .env found in cwd is denied by absolute path");
    assert.ok(st.permissions.deny.some((r) => /^read_file\(.*[\\/]\.ssh\)$/.test(r)), "~/.ssh is denied");
    assert.ok(!a.includes("--sandbox"));

    await srv.call("ask_gemini", { prompt: "x", cwd: s.work, write: true, web_search: true, model: "gemini-x", effort: "low" });
    a = last(); st = settings(a);
    assert.equal(st.agentMode, "accept-edits");
    assert.equal(st.enableTerminalSandbox, true);
    assert.equal(st.allowNonWorkspaceAccess, false, "no writes outside cwd");
    assert.ok(st.permissions.allow.includes("read_file(*)") && st.permissions.allow.includes("read_url(*)"));
    assert.ok(!st.permissions.deny.includes("write_file(*)"));
    assert.ok(a.includes("--sandbox"));
    assert.equal(a[a.indexOf("--model") + 1], "gemini-x");
    assert.equal(a[a.indexOf("--effort") + 1], "low");
  } finally { srv.kill(); }
});

test("Gemini agent: .env names are denied even where the file does not exist yet", async () => {
  const { denyTargets } = await import("../src/agents/gemini.mjs");
  const s = sandbox();
  mkdirSync(join(s.work, "api"), { recursive: true });
  const t = denyTargets(["**/.env", "**/.env.*", "**/*.pem"], s.work);
  for (const p of [join(s.work, ".env"), join(s.work, "api", ".env"), join(s.work, ".env.local"), join(s.work, "api", ".env.production")]) {
    assert.ok(t.includes(p), `${p} is denied before it exists`);
  }
  assert.ok(!t.some((p) => p.endsWith(".pem")), "*.pem cannot be listed in advance");
});

test("Gemini agent: a run stopped by a permission prompt says why", async () => {
  const s = sandbox();
  const srv = server("ask_gemini", { ...s.env, FAKE_ABORT: "1" });
  try {
    const r = await srv.call("ask_gemini", { prompt: "x", cwd: s.work, write: true });
    assert.ok(r.isError, r.text);
    assert.match(r.text, /Gemini stopped before finishing: .*"write_file" permission.*outside cwd/);
  } finally { srv.kill(); }
});

test("Gemini agent: resume passes --conversation", async () => {
  const s = sandbox();
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_gemini", { ...s.env, FAKE_ARGS_FILE: argsFile });
  try {
    const first = await srv.call("ask_gemini", { prompt: "x", cwd: s.work });
    const id = first.text.match(/\[session_id: ([^\]]+)\]/)[1];
    const again = await srv.call("ask_gemini", { prompt: "y", cwd: s.work, session_id: id });
    assert.ok(again.text.includes(`[session_id: ${id}]`));
    const a = JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").pop()).slice(1);
    assert.equal(a[a.indexOf("--conversation") + 1], id);
  } finally { srv.kill(); }
});
