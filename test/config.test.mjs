import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, server, cli, BIN } from "./helpers.mjs";

test("config set/get/reset, validation, broken file left alone", () => {
  const s = sandbox();
  assert.equal(cli(s.env, "config", "set", "codex.allow_write", "false").status, 0);
  assert.equal(cli(s.env, "config", "get", "codex.allow_write").stdout.trim(), "false");
  const bad = cli(s.env, "config", "set", "timeout_s", "abc");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /timeout_s expects an integer/);
  assert.match(cli(s.env, "config", "set", "nope", "1").stderr, /unknown setting: nope/);
  assert.match(cli(s.env, "config", "set", "codex.codex_bin", "/x").stderr, /only be set globally/);
  const before = readFileSync(join(s.config, "config.json"), "utf8");
  assert.deepEqual(JSON.parse(before).codex, { allow_write: false }, "invalid values were not written");
  assert.equal(cli(s.env, "config", "set", "deny_paths", "a/**, b/**").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(s.config, "config.json"), "utf8")).global.deny_paths, ["a/**", "b/**"]);
  assert.equal(cli(s.env, "config", "reset", "codex.allow_write").status, 0);
  assert.match(cli(s.env, "config", "get", "codex.allow_write").stdout, /true \(default\)/);

  writeFileSync(join(s.config, "config.json"), "{ broken");
  const r = cli(s.env, "config", "set", "timeout_s", "100");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(readFileSync(join(s.config, "config.json"), "utf8"), "{ broken", "a broken file is never overwritten");
});

test("precedence: default < global < agent section < env", () => {
  const s = sandbox();
  mkdirSync(s.config, { recursive: true });
  writeFileSync(join(s.config, "config.json"), JSON.stringify({ global: { timeout_s: 100, lock_wait_s: 50 }, codex: { timeout_s: 200 } }));
  const out = cli({ ...s.env, BRIGHELLA_LOCK_WAIT_S: "7" }, "config", "list", "codex").stdout;
  assert.match(out, /timeout_s\s+200\s+file:codex/);
  assert.match(out, /lock_wait_s\s+7\s+env:BRIGHELLA_LOCK_WAIT_S/);
  assert.match(out, /max_timeout_s\s+600\s+default/);
  const claude = cli(s.env, "config", "list", "claude").stdout;
  assert.match(claude, /timeout_s\s+100\s+file:global/);
});

test("settings apply to the next call without restart, and allow_* caps the master", async () => {
  const s = sandbox();
  const srv = server("ask_codex", s.env);
  try {
    assert.ok(!(await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true })).isError);
    cli(s.env, "config", "set", "codex.allow_write", "false");
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.ok(r.isError && /disabled by your settings \(allow_write=false\)/.test(r.text), r.text);
    assert.ok(!(await srv.call("ask_codex", { prompt: "x", cwd: s.work })).isError, "read-only still works");
    cli(s.env, "config", "set", "allow_web_search", "false");
    assert.ok((await srv.call("ask_codex", { prompt: "x", cwd: s.work, web_search: true })).isError);
    cli(s.env, "config", "set", "codex.max_effort", "high");
    assert.ok(!(await srv.call("ask_codex", { prompt: "x", cwd: s.work, effort: "high" })).isError);
    cli(s.env, "config", "set", "codex.max_timeout_s", "10");
    cli(s.env, "config", "set", "codex.lock_wait_s", "0");
    // a file that cannot be read stops the calls: the user's limits would not apply
    writeFileSync(join(s.config, "config.json"), "{ broken");
    const broken = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    assert.ok(broken.isError && /settings have a problem[\s\S]*not valid JSON/.test(broken.text), broken.text);
    writeFileSync(join(s.config, "config.json"), '{"global":{"allow_write":"non"}}');
    assert.ok((await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true })).isError, "a limit with a wrong value");
  } finally { srv.kill(); }
});

test("interactive menu works with piped input", () => {
  const s = sandbox();
  const r = spawnSync(process.execPath, [BIN, "config"], { env: s.env, input: "l\n7\ntrue\n\nq\n", encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set to true\./);
  assert.equal(cli(s.env, "config", "get", "claude.strict_read").stdout.trim(), "true");
});

test("brighella usage sums calls, tokens and cost per agent from the log", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude", s.env);
  try {
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    await srv.call("ask_claude", { prompt: "x", cwd: s.work });
  } finally { srv.kill(); }
  const out = cli(s.env, "usage").stdout;
  // agent calls ok failed timeout cancel quota writes median p90 time input cached output thinking cost
  assert.match(out, /^codex\s+2\s+100%\s+0\s+0\s+0\s+0\s+0\s+\S+ s\s+\S+ s\s+\d+ min\s+20\s+4\s+6\s+0\s+-$/m, out);
  assert.match(out, /^claude\s+1\s+100%\s+0\s+0\s+0\s+0\s+0\s+\S+ s\s+\S+ s\s+\d+ min\s+20\s+0\s+5\s+0\s+\$0\.00$/m, out);
  const j = JSON.parse(cli(s.env, "usage", "--json", "--days", "1").stdout);
  assert.equal(j.agents.codex.calls, 2);
  assert.equal(j.agents.claude.cost, 0.0012);
  assert.match(cli(s.env, "usage", "--days", "x").stderr, /--days expects/);
});

// A real pseudo-terminal, through Python's pty module (macOS and Linux).
const python = process.platform === "win32" ? null : ["python3"].find((x) => spawnSync(x, ["-c", "import pty"]).status === 0);
test("questions show what the user types in a terminal", { skip: !python && "needs python3 with pty" }, () => {
  const s = sandbox();
  const script = `
import os, pty, sys, time, select
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
out = b""
def until(text):
    global out
    end = time.time() + 20
    while text not in out and time.time() < end:
        if select.select([fd], [], [], 0.1)[0]:
            try: out += os.read(fd, 4096)
            except OSError: return
until(b"[2]: ")
out = b""
os.write(fd, b"3")
until(b"3")
print("ECHO" if b"3" in out else "NO ECHO")
os.write(fd, b"\\n")
until(b"[y/N]: ")
os.write(fd, b"n\\n")
until(b"5 tasks at once")
print("SAVED" if b"5 tasks at once" in out else "NOT SAVED")
`;
  const r = spawnSync(python, ["-c", script, process.execPath, BIN, "config", "security"], { env: s.env, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.stdout.trim(), "ECHO\nSAVED", r.stdout + r.stderr);
  assert.equal(cli(s.env, "config", "get", "max_parallel").stdout.trim(), "5");
});
