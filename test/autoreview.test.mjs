// The Stop hook that has another agent review what Claude changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, cli, special, BIN } from "./helpers.mjs";

const git = (cwd, ...a) => assert.equal(spawnSync("git", a, { cwd }).status, 0);
function repo(answer) {
  const s = sandbox();
  s.log = join(s.root, "calls");
  s.env.CALLS_LOG = s.log;
  s.env.BRIGHELLA_CODEX_BIN = special(s, "codex", `if (a[0] !== "exec" || a.includes("--help")) real(); else { fs.appendFileSync(process.env.CALLS_LOG, a.at(-1) + "\\n=====\\n"); if (${JSON.stringify(answer)} === "crash") process.exit(1); fs.writeFileSync(a[a.indexOf("-o") + 1], ${JSON.stringify(answer)}); console.log(JSON.stringify({ type: "thread.started", thread_id: "t" })); }`);
  writeFileSync(join(s.work, "a.txt"), "one\n");
  git(s.work, "init", "-q"); git(s.work, "add", "-A"); git(s.work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  s.calls = () => (existsSync(s.log) ? readFileSync(s.log, "utf8").split("=====").length - 1 : 0);
  s.stop = (extra = {}, env = {}) => { const r = spawnSync(process.execPath, [BIN, "review-hook"], { env: { ...s.env, ...env }, encoding: "utf8", input: JSON.stringify({ cwd: s.work, stop_hook_active: false, ...extra }) }); assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null; };
  return s;
}

test("auto-review: FIX goes back to Claude, once per turn and once per change", () => {
  const s = repo("FIX\na.txt:1 is wrong");
  assert.equal(s.stop(), null, "no change, no review");
  assert.equal(s.calls(), 0);
  writeFileSync(join(s.work, "a.txt"), "two\n");
  writeFileSync(join(s.work, ".env"), "KEY=hunter2\n");
  const r = s.stop();
  assert.equal(r.decision, "block");
  assert.match(r.reason, /review by Codex[\s\S]*a\.txt:1 is wrong/);
  assert.ok(!readFileSync(s.log, "utf8").includes("hunter2"));
  assert.equal(s.stop(), null, "same change");
  writeFileSync(join(s.work, "a.txt"), "three\n");
  assert.equal(s.stop({ stop_hook_active: true }), null, "Claude is answering a review");
  assert.equal(s.stop(), null, "and its fix is not reviewed again");
  assert.equal(s.calls(), 1);
  writeFileSync(join(s.work, "a.txt"), "four\n");
  assert.equal(s.stop({}, { BRIGHELLA_JOB: "deadbeef" }), null, "never inside a called agent");
  cli(s.env, "config", "set", "auto_review_per_day", "1");
  assert.equal(s.stop(), null, "daily cap");
  assert.equal(s.calls(), 1);
});

test("auto-review: KEEP, no verdict and failures let Claude stop", () => {
  for (const answer of ["KEEP\nall good", "I think it is fine, no need to change", "crash"]) {
    const s = repo(answer);
    writeFileSync(join(s.work, "a.txt"), "two\n");
    assert.equal(s.stop(), null, answer);
    assert.equal(s.calls(), 1);
  }
  const s = repo("FIX");
  assert.equal(spawnSync(process.execPath, [BIN, "review-hook"], { env: s.env, input: "not json" }).status, 0);
  assert.equal(s.stop({ cwd: s.root }), null, "outside git");
});

test("setup --auto-review adds the Stop hook, keeps others, and undoes it", () => {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex") };
  const f = join(s.home, ".claude", "settings.json");
  mkdirSync(join(s.home, ".claude"), { recursive: true });
  const before = { hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] } };
  writeFileSync(f, JSON.stringify(before, null, 2) + "\n");
  const read = () => JSON.parse(readFileSync(f, "utf8"));
  assert.equal(cli(env, "setup", "--yes", "--auto-review").status, 0);
  assert.equal(read().hooks.Stop.length, 2);
  assert.match(read().hooks.Stop[1].hooks[0].command, /brighella.* review-hook$/);
  cli(env, "setup", "--yes");
  assert.equal(read().hooks.Stop.length, 2, "remembered, not doubled");
  cli(env, "setup", "--yes", "--no-auto-review");
  assert.deepEqual(read().hooks, before.hooks);
  cli(env, "setup", "--yes", "--auto-review");
  cli(env, "uninstall");
  assert.deepEqual(read(), before);
});
