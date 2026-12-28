// Two conversations = two server processes, as with two Claude Code (or Codex) sessions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, sid, sleep } from "./helpers.mjs";

const MS = 2500; // long enough that machine load does not blur serial vs parallel

for (const expose of ["ask_codex", "ask_claude", "ask_gemini"]) {
  test(`${expose}: per-folder write lock`, async (t) => {
    const s = sandbox();
    mkdirSync(join(s.work, "sub"));
    mkdirSync(join(s.root, "other"));
    const env = { ...s.env, FAKE_MS: String(MS) };
    const A = server(expose, env), B = server(expose, env);
    const locksLeft = () => readdirSync(join(s.state, "locks")).filter((f) => f.endsWith(".lock"));
    t.after(() => { A.kill(); B.kill(); });
    // Baseline: one call alone on this machine (slow or loaded machines take longer than MS).
    mkdirSync(join(s.root, "base"));
    await A.call(expose, { prompt: "x", cwd: join(s.root, "base"), write: true }); // warm-up
    const base = (await A.call(expose, { prompt: "x", cwd: join(s.root, "base"), write: true })).ms;
    const parallelMax = base + 0.8 * MS; // less than two calls in a row (base + MS)

    await t.test("same folder: writes run one after the other", async () => {
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: s.work, write: true })]);
      assert.ok(!r1.isError && !r2.isError, r1.text + r2.text);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50, `${r1.ms} / ${r2.ms}`);
    });
    await t.test("subfolder waits for its parent", async () => {
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: join(s.work, "sub"), write: true })]);
      assert.ok(!r1.isError && !r2.isError, `${r1.text} | ${r2.text}`);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50, `${r1.ms} / ${r2.ms}`);
    });
    await t.test("read-only and another folder run in parallel", async () => {
      const [, r2, r3] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: s.work }),
        B.call(expose, { prompt: "x", cwd: join(s.root, "other"), write: true })]);
      assert.ok(r2.ms < parallelMax && r3.ms < parallelMax, `${r2.ms} / ${r3.ms} (one call alone: ${base})`);
    });
    await t.test("wait limit gives a clear message", async () => {
      const C = server(expose, { ...env, BRIGHELLA_LOCK_WAIT_S: "0" });
      try {
        await C.request("ping").promise; // startup can take a few seconds (Windows process-tree walk)
        const first = A.call(expose, { prompt: "x", cwd: s.work, write: true });
        await sleep(150);
        const r2 = await C.call(expose, { prompt: "x", cwd: s.work, write: true });
        assert.ok(r2.isError && /Folder busy/.test(r2.text), r2.text);
        assert.ok(!(await first).isError);
      } finally { C.kill(); }
    });
    await t.test("a dead process's lock is ignored", async () => {
      writeFileSync(join(s.state, "locks", "999999-dead.lock"), JSON.stringify({ pid: 999999, cwd: s.work, ts: Date.now(), ttl: 600000 }));
      const r = await A.call(expose, { prompt: "x", cwd: s.work, write: true });
      assert.ok(!r.isError && r.ms < parallelMax, `${r.ms} (one call alone: ${base})`);
    });
    await t.test("continuing a write session locks its folder, and only works there", async () => {
      const first = await A.call(expose, { prompt: "x", cwd: s.work, write: true });
      const id = sid(first.text);
      const away = await A.call(expose, { prompt: "x", cwd: s.root, session_id: id, write: true });
      assert.ok(away.isError && /Continue it with that cwd/.test(away.text), away.text);
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, session_id: id, write: true }), B.call(expose, { prompt: "x", cwd: s.work, write: true })]);
      assert.ok(!r1.isError && !r2.isError, `${r1.text}\n${r2.text}`);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50, `${r1.ms} / ${r2.ms} (one call alone: ${base})`);
    });
    await t.test("no lock left", () => assert.deepEqual(locksLeft(), []));
  });
}

test("mutex: Windows delete-in-progress errors mean busy, elsewhere they are real errors", async () => {
  const { mutexTaken } = await import("../src/lock.mjs");
  for (const c of ["EEXIST", "EPERM", "EACCES", "EBUSY"]) assert.ok(mutexTaken(c, "win32"), c);
  assert.ok(mutexTaken("EEXIST", "linux"));
  assert.ok(!mutexTaken("EPERM", "linux") && !mutexTaken("ENOENT", "win32"));
});

test("four processes fighting for one folder: no error, never two at once", async () => {
  const s = sandbox();
  const script = join(s.root, "fight.mjs");
  writeFileSync(script, `
import { acquireWriteLock } from ${JSON.stringify(new URL("../src/lock.mjs", import.meta.url).href)};
import { openSync, closeSync, unlinkSync } from "node:fs";
const [dir, marker] = process.argv.slice(2);
for (let i = 0; i < 25; i++) {
  const release = await acquireWriteLock(dir, { deadline: Date.now() + 60000, ttl: 60000, pollMs: 2 });
  closeSync(openSync(marker, "wx")); // fails if another process is inside
  await new Promise((r) => setTimeout(r, 1));
  unlinkSync(marker);
  release();
}
`);
  const { spawn } = await import("node:child_process");
  const runs = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve) => {
    const p = spawn(process.execPath, [script, s.work, join(s.root, "inside")], { env: s.env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, err }));
  })));
  for (const r of runs) assert.equal(r.code, 0, r.err);
  assert.deepEqual(readdirSync(join(s.state, "locks")).filter((f) => f.endsWith(".lock")), []);
});
