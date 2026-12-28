// What must never happen: a patch on the wrong lines, a denied file in a copy, a private file that
// others can read, a limit that two conversations pass together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, server, cli, jobId, sid, special, BIN } from "./helpers.mjs";
import { cutBytes, fit } from "../src/text.mjs";
import { rulePaths } from "../src/agents/claude.mjs";
import { turn } from "../src/autoreview.mjs";
import { deniedInside } from "../src/deny.mjs";

const git = (cwd, ...a) => { const r = spawnSync("git", a, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const repo = (cwd, files) => {
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(cwd, f, ".."), { recursive: true }); writeFileSync(join(cwd, f), t); }
  git(cwd, "init", "-q"); git(cwd, "config", "core.autocrlf", "false"); git(cwd, "add", "-A"); git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
};
// applyJob in a process of its own, with the state folder of the sandbox.
const applyJob = (s, id, undo = false) => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { applyJob } from ${JSON.stringify(new URL("../src/apply.mjs", import.meta.url).href)}; try { console.log(await applyJob(${JSON.stringify(id)}, { undo: ${undo} })); } catch (e) { console.log("ERROR " + e.message); }`], { env: s.env, encoding: "utf8" });
  return r.stdout + r.stderr;
};

test("a patch is applied and undone only on the exact files it was made from", async () => {
  const s = sandbox(), block = "a\nb\nc\nold\nd\ne\nf\n", file = () => readFileSync(join(s.work, "a.txt"), "utf8");
  repo(s.work, { "a.txt": block + "middle\n" + block });
  git(s.work, "config", "diff.srcPrefix", "old/"); git(s.work, "config", "diff.dstPrefix", "new/");
  const after = block.replace("old", "new") + "middle\n" + block;
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: after });
  try {
    const id = jobId((await srv.call("ask_codex", { prompt: "x", cwd: s.work, patch: true })).text);
    // The first block is gone: git alone would change the second one.
    writeFileSync(join(s.work, "a.txt"), "middle\n" + block);
    assert.match(applyJob(s, id), /ERROR It does not apply/);
    assert.equal(file(), "middle\n" + block);
    writeFileSync(join(s.work, "a.txt"), block + "middle\n" + block);
    assert.match(applyJob(s, id), /^Applied: 1 file/);
    assert.equal(file(), after);
    writeFileSync(join(s.work, "a.txt"), after + "more work\n");
    assert.match(applyJob(s, id, true), /ERROR It cannot be undone/);
    writeFileSync(join(s.work, "a.txt"), after);
    assert.match(applyJob(s, id, true), /^Undone/);
    // Another folder at the same place.
    renameSync(s.work, `${s.work}-moved`);
    mkdirSync(s.work); repo(s.work, { "a.txt": block + "middle\n" + block });
    assert.match(applyJob(s, id), /ERROR .*no longer the folder/);
  } finally { srv.kill(); }
});

test("the undo command of a write call leaves later work in other files alone", async () => {
  const s = sandbox();
  repo(s.work, { "a.txt": "one\n", "b.txt": "one\n" });
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    writeFileSync(join(s.work, "b.txt"), "my later work\n");
    const undo = r.text.match(/Undo: (.+)/)[1].replace(/ {2}\(then.*/, "");
    assert.equal(spawnSync(undo, { shell: true }).status, 0, undo);
    assert.equal(readFileSync(join(s.work, "a.txt"), "utf8"), "one\n");
    assert.equal(readFileSync(join(s.work, "b.txt"), "utf8"), "my later work\n");
  } finally { srv.kill(); }
});

test("denied folders inside a repository: never in a copy, a diff or a relay", async () => {
  const s = sandbox();
  repo(s.work, { "a.txt": "one\n", "clients/list.txt": "hunter2\n" });
  assert.equal(cli(s.env, "config", "set", "deny_paths", `${join(s.work, "clients")}/**`).status, 0);
  for (const d of ["clients", "..private"]) assert.deepEqual(deniedInside(s.work, [`${join(s.work, d)}/**`]), [d]);
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    for (const mode of ["patch", "worktree"]) {
      const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, [mode]: true });
      assert.ok(r.isError); assert.match(r.text, /denied path \(clients\)/);
    }
    const relay = (cwd) => srv.call("ask_team", { mode: "relay", prompt: "x", cwd, agents: ["codex", "claude"] });
    assert.match((await relay(join(s.work, "clients"))).text, /cwd is inside a denied path/);
    assert.match((await relay(s.work)).text, /denied path \(clients\)/);
    // Edited in place: the review of another agent does not get the denied file.
    writeFileSync(join(s.work, "clients", "list.txt"), "hunter3\n");
    const w = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    const args = join(s.root, "args.jsonl");
    const srv2 = server("ask_codex,ask_claude", { ...s.env, FAKE_ARGS_FILE: args });
    try { await srv2.call("review_job", { job_id: jobId(w.text) }); } finally { srv2.kill(); }
    const sent = readFileSync(args, "utf8");
    assert.match(sent, /\+two/); assert.ok(!sent.includes("hunter"));
  } finally { srv.kill(); }
});

test("what jobs leave on disk is for this user only, and keep_prompts=false keeps nothing of the request", async () => {
  const s = sandbox();
  repo(s.work, { "a.txt": "one\n" });
  cli(s.env, "config", "set", "keep_prompts", "false");
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const r = await srv.call("ask_codex", { prompt: "the zebra plan", cwd: s.work, worktree: true });
    assert.ok(!r.isError, r.text);
    await srv.call("ask_all", { prompt: "the zebra plan", cwd: s.work });
    const jobs = join(s.state, "jobs");
    for (const f of readdirSync(jobs)) {
      if (f.endsWith(".json")) assert.ok(!readFileSync(join(jobs, f), "utf8").includes("zebra"), f);
      if (process.platform !== "win32" && statSync(join(jobs, f)).isFile()) assert.equal(statSync(join(jobs, f)).mode & 0o077, 0, f);
    }
    if (process.platform !== "win32") assert.equal(statSync(s.state).mode & 0o077, 0);
    assert.ok(!git(s.work, "log", "--all", "--format=%B").includes("zebra"));
  } finally { srv.kill(); }
});

test("limits: two conversations at the same time never pass the cap together", async () => {
  const s = sandbox();
  cli(s.env, "config", "set", "codex.max_calls_per_hour", "3");
  const srvs = [1, 2, 3].map(() => server("ask_codex", s.env));
  try {
    const all = await Promise.all(srvs.flatMap((x) => [1, 2, 3].map(() => x.call("ask_codex", { prompt: "x", cwd: s.work }))));
    assert.equal(all.filter((r) => !r.isError).length, 3, all.map((r) => r.text.slice(0, 80)).join("\n"));
  } finally { srvs.forEach((x) => x.kill()); }
});

test("a session that wrote is continued only in its own folder", async () => {
  const s = sandbox();
  repo(s.work, { "a.txt": "one\n", "sub/b.txt": "b\n" });
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const id = sid((await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true })).text);
    assert.ok((await srv.call("ask_codex", { prompt: "y", cwd: join(s.work, "sub"), session_id: id })).isError);
  } finally { srv.kill(); }
});

test("race: an agent that says nothing does not win", async () => {
  const s = sandbox();
  s.env.BRIGHELLA_CODEX_BIN = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real(); else console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));`);
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_MS: "400" });
  try {
    const r = await srv.call("ask_team", { mode: "race", prompt: "x", cwd: s.work });
    assert.match(r.text, /Claude won the race/); assert.match(r.text, /Codex: (no final message|failed)/);
  } finally { srv.kill(); }
});

test("printed commands on Windows: a $ in a file name is not replaced by the shell", { skip: process.platform !== "win32" }, async () => {
  const s = sandbox();
  repo(s.work, { "$id.txt": "one\n" });
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "$id.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const undo = (await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true })).text.match(/Undo: (.+)/)[1];
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", undo], { encoding: "utf8" });
    assert.equal(readFileSync(join(s.work, "$id.txt"), "utf8"), "one\n", undo + r.stderr);
    // The same settings command as INSTALL.md, as PowerShell passes it.
    spawnSync("powershell.exe", ["-NoProfile", "-Command", `node "${BIN}" config set deny_paths "~/.ssh/**,**/.env"`], { env: s.env });
    assert.match(cli(s.env, "config", "get", "deny_paths").stdout, /\["~\/\.ssh\/\*\*","\*\*\/\.env"\]/);
  } finally { srv.kill(); }
});

test("cutBytes and fit stay under the limit and share it", () => {
  assert.equal(cutBytes("short", 100), "short");
  const cut = cutBytes("é".repeat(100), 51, "!");
  assert.ok(Buffer.byteLength(cut) <= 51 && !cut.includes("\uFFFD") && cut.endsWith("!"));
  assert.ok(cutBytes("x".repeat(50), -5, "").length === 0);
  const [a, b, c] = fit(["x".repeat(10), "y".repeat(1000), "z".repeat(1000)], 410, "");
  assert.deepEqual([a.length, b.length, c.length], [10, 200, 200]);
});

test("Claude's rules: an absolute path is one of the disk, a folder is denied with what it holds", () => {
  assert.deepEqual(rulePaths("~/.ssh/**"), ["~/.ssh/**"]);
  assert.deepEqual(rulePaths("**/.env"), ["**/.env", "**/.env/**"]);
  assert.deepEqual(rulePaths("/srv/keys"), ["//srv/keys", "//srv/keys/**"]);
  assert.deepEqual(rulePaths("C:\\Users\\bob\\keys\\**"), ["//c/Users/bob/keys/**"]);
});

test("auto-review reads what Claude did in this turn", () => {
  const s = sandbox(), f = join(s.root, "t.jsonl");
  const say = (...l) => writeFileSync(f, l.map((x) => JSON.stringify(x)).join("\n") + "\n");
  const user = { type: "user", message: { content: "hi" } }, result = { type: "user", message: { content: [{ type: "tool_result" }] } };
  const use = (name) => ({ type: "assistant", message: { content: [{ type: "tool_use", name }] } });
  say(user, use("Edit"), result, user, use("Read"), result);
  assert.deepEqual(turn(f), { edits: false, commands: false });
  say(user, use("Bash"), result, use("Edit"), result);
  assert.deepEqual(turn(f), { edits: true, commands: true });
  assert.equal(turn(join(s.root, "none")), null);
  // Changes that were there before: not reviewed when Claude only answered.
  repo(s.work, { "a.txt": "one\n" });
  writeFileSync(join(s.work, "a.txt"), "mine\n");
  say(user, use("Read"), result);
  const args = join(s.root, "args.jsonl");
  const stop = () => spawnSync(process.execPath, [BIN, "review-hook"], { env: { ...s.env, FAKE_ARGS_FILE: args }, encoding: "utf8", input: JSON.stringify({ cwd: s.work, transcript_path: f }) });
  assert.equal(stop().status, 0);
  assert.ok(!existsSync(args) || !readFileSync(args, "utf8").includes("mine"));
});

test("uninstall leaves the user's own files and timeout; CLAUDE_CONFIG_DIR is followed", () => {
  const s = sandbox(), data = join(s.root, "data"), conf = join(s.root, "claude-conf");
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, BRIGHELLA_DATA_DIR: data, CLAUDE_CONFIG_DIR: conf, BRIGHELLA_FORCE_COPY: "1" };
  mkdirSync(join(data, "1.2.3-project", "src"), { recursive: true }); writeFileSync(join(data, "1.2.3-project", "src", "setup.mjs"), "x"); writeFileSync(join(data, "mine.txt"), "x"); mkdirSync(conf);
  const settings = join(conf, "settings.json");
  assert.equal(cli(env, "setup", "--yes", "--only", "claude").status, 0);
  assert.ok(existsSync(join(conf, "commands", "brighella", "ask.md")) && !existsSync(join(s.home, ".claude")));
  const j = JSON.parse(readFileSync(settings, "utf8")); j.env.MCP_TOOL_TIMEOUT = "42"; writeFileSync(settings, JSON.stringify(j));
  assert.equal(cli(env, "uninstall").status, 0);
  assert.equal(JSON.parse(readFileSync(settings, "utf8")).env.MCP_TOOL_TIMEOUT, "42");
  assert.deepEqual(readdirSync(data).sort(), ["1.2.3-project", "mine.txt"]);
});

test("setup never replaces a folder that is not Brighella's, nor a command the user copied", () => {
  const s = sandbox(), data = join(s.root, "data"), { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, BRIGHELLA_DATA_DIR: data, BRIGHELLA_FORCE_COPY: "1" };
  mkdirSync(join(data, version), { recursive: true }); writeFileSync(join(data, version, "mine.txt"), "x");
  assert.notEqual(cli(env, "setup", "--yes", "--only", "claude").status, 0);
  assert.ok(existsSync(join(data, version, "mine.txt")));
  delete env.BRIGHELLA_FORCE_COPY;
  const dir = join(s.home, ".claude", "commands", "brighella");
  assert.equal(cli(env, "setup", "--yes", "--only", "claude").status, 0);
  writeFileSync(join(dir, "my-ask.md"), readFileSync(join(dir, "ask.md")));
  assert.equal(cli(env, "setup", "--yes", "--only", "claude").status, 0);
  assert.equal(cli(env, "uninstall").status, 0);
  assert.deepEqual(readdirSync(dir), ["my-ask.md"]);
});

test("two Claude Code folders: each has its own choices and gets its own settings back", () => {
  const s = sandbox(), dirs = ["A", "B"].map((x) => join(s.root, x));
  const env = (d) => ({ ...s.env, HOME: s.home, USERPROFILE: s.home, CLAUDE_CONFIG_DIR: d });
  const read = (d) => readFileSync(join(d, "settings.json"), "utf8");
  dirs.forEach((d, i) => { mkdirSync(d); writeFileSync(join(d, "settings.json"), JSON.stringify({ env: { MCP_TOOL_TIMEOUT: String(1000 + i) } })); });
  assert.equal(cli(env(dirs[0]), "setup", "--yes", "--only", "claude", "--auto-review").status, 0);
  assert.equal(cli(env(dirs[1]), "setup", "--yes", "--only", "claude").status, 0);
  assert.ok(read(dirs[0]).includes("review-hook") && !read(dirs[1]).includes("review-hook"));
  for (const d of [dirs[1], dirs[0]]) assert.equal(cli(env(d), "uninstall", "--only", "claude").status, 0);
  dirs.forEach((d, i) => assert.deepEqual(JSON.parse(read(d)), { env: { MCP_TOOL_TIMEOUT: String(1000 + i) } }));
});

test("expect: the checker asked for is never replaced by another one", async () => {
  const s = sandbox(), srv = server("ask_codex,ask_claude", { ...s.env, BRIGHELLA_GEMINI_BIN: join(s.root, "none") });
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, expect: ["it works"], review_by: "gemini" });
    assert.match(r.text, /NOT CHECKED[\s\S]*checker gemini is unavailable/); assert.ok(!/checked by Claude/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("previews send nothing and see the whole request: recipe, relay step with a key", async () => {
  const s = sandbox(), args = join(s.root, "args.jsonl"), srv = server("ask_codex,ask_claude", { ...s.env, FAKE_ARGS_FILE: args });
  try {
    assert.match((await srv.call("run_recipe", { name: "second-opinion", input: "tabs or spaces", cwd: s.work, preview: true })).text, /nothing was sent/);
    const steps = [{ agent: "codex", prompt: `use sk-${"a".repeat(30)}` }, { agent: "claude", prompt: "check" }];
    assert.match((await srv.call("ask_team", { mode: "relay", prompt: "x", cwd: s.work, steps, preview: true })).text, /WARNING: the prompt seems to contain a key/);
    assert.ok(!existsSync(args) || !readFileSync(args, "utf8").includes("tabs or spaces"));
  } finally { srv.kill(); }
});

test("review_job: a saved patch of a file denied since then is refused", async () => {
  const s = sandbox();
  repo(s.work, { "client.txt": "one\n" });
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_WRITE: "client.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const id = jobId((await srv.call("ask_codex", { prompt: "x", cwd: s.work, patch: true })).text);
    cli(s.env, "config", "set", "claude.deny_paths", "**/client.txt");
    const r = await srv.call("review_job", { job_id: id });
    assert.ok(r.isError); assert.match(r.text, /client\.txt is denied/);
  } finally { srv.kill(); }
});

test("setup again: Enter keeps the settings chosen before", () => {
  const s = sandbox();
  cli(s.env, "config", "set", "max_parallel", "7");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { wizard } from ${JSON.stringify(new URL("../src/wizard.mjs", import.meta.url).href)}; console.log("ANSWER " + await wizard({}));`], { env: s.env, encoding: "utf8", input: "\n" });
  assert.match(r.stdout, /ANSWER current/, r.stderr);
  assert.match(cli(s.env, "config", "get", "max_parallel").stdout, /7/);
});

test("a link that leads to a denied folder is denied too", { skip: process.platform === "win32" }, async () => {
  const s = sandbox(), real = join(s.root, "real");
  mkdirSync(real); symlinkSync(real, join(s.root, "link"));
  cli(s.env, "config", "set", "deny_paths", `${join(s.root, "link")}/**`);
  const srv = server("ask_codex", s.env);
  try { assert.match((await srv.call("ask_codex", { prompt: "x", cwd: real })).text, /denied path/); } finally { srv.kill(); }
});

test("install example contains every default denied path", async () => {
  const { DEFAULT_DENY } = await import("../src/config.mjs");
  const text = readFileSync(new URL("../docs/INSTALL.md", import.meta.url), "utf8");
  const paths = text.match(/config set deny_paths "([^"]+)"/)[1].split(",");
  for (const p of DEFAULT_DENY) assert.ok(paths.includes(p), p);
  assert.ok(paths.includes("~/clients/**"));
});

test("diffText respects empty and large file lists", async () => {
  const { snapshot, diffText } = await import("../src/checkpoint.mjs");
  const s = sandbox(); repo(s.work, { "a.txt": "one\n", "b.txt": "one\n" });
  const snap = snapshot(s.work, "12345678");
  writeFileSync(join(s.work, "a.txt"), "two\n"); writeFileSync(join(s.work, "b.txt"), "two\n");
  assert.equal(diffText(snap, { files: [] }), "");
  const diff = diffText(snap, { files: [...Array.from({ length: 200 }, (_, i) => `missing${i}`), "a.txt"] });
  assert.match(diff, /a\.txt/); assert.doesNotMatch(diff, /b\.txt/);
});

test("group step time uses the agent timeout and the remaining time", async () => {
  const { stepTime } = await import("../src/group.mjs");
  const { effective } = await import("../src/config.mjs");
  assert.equal(stepTime({ deadline: Infinity }, undefined, "codex"), effective("codex").values.timeout_s);
  assert.ok(stepTime({ deadline: Date.now() + 20_000 }, 100, "codex") <= 20);
});

test("read-only transcript tools do not count as commands", () => {
  const s = sandbox(), f = join(s.root, "tools.jsonl");
  const user = { type: "user", message: { content: "hi" } };
  for (const name of ["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "TodoWrite", "BashOutput", "ExitPlanMode", "AskUserQuestion", "ToolSearch", "TaskList", "TaskGet", "Bash", "Task", "Agent", "mcp__test"]) {
    writeFileSync(f, [user, { type: "assistant", message: { content: [{ type: "tool_use", name }] } }].map(JSON.stringify).join("\n"));
    assert.equal(turn(f).commands, ["Bash", "Task", "Agent", "mcp__test"].includes(name), name);
  }
});
