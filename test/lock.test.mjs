// Two conversations = two server processes, as with two Claude Code (or Codex) sessions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, sid, sleep } from "./helpers.mjs";

const MS = 1000;

for (const expose of ["ask_codex", "ask_claude", "ask_gemini"]) {
  test(`${expose}: per-folder write lock`, async (t) => {
    const s = sandbox();
    mkdirSync(join(s.work, "sub"));
    mkdirSync(join(s.root, "other"));
    const env = { ...s.env, FAKE_MS: String(MS) };
    const A = server(expose, env), B = server(expose, env);
    const locksLeft = () => readdirSync(join(s.state, "locks")).filter((f) => f.endsWith(".lock"));
    t.after(() => { A.kill(); B.kill(); });

    await t.test("same folder: writes run one after the other", async () => {
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: s.work, write: true })]);
      assert.ok(!r1.isError && !r2.isError, r1.text + r2.text);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50, `${r1.ms} / ${r2.ms}`);
    });
    await t.test("subfolder waits for its parent", async () => {
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: join(s.work, "sub"), write: true })]);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50);
    });
    await t.test("read-only and another folder run in parallel", async () => {
      const [, r2, r3] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.work, write: true }), B.call(expose, { prompt: "x", cwd: s.work }),
        B.call(expose, { prompt: "x", cwd: join(s.root, "other"), write: true })]);
      assert.ok(r2.ms < 1.6 * MS && r3.ms < 1.6 * MS, `${r2.ms} / ${r3.ms}`);
    });
    await t.test("wait limit gives a clear message", async () => {
      const C = server(expose, { ...env, BRIGHELLA_LOCK_WAIT_S: "0" });
      try {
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
      assert.ok(!r.isError && r.ms < 2 * MS, `${r.ms}`);
    });
    await t.test("resuming a write session locks its original folder", async () => {
      const first = await A.call(expose, { prompt: "x", cwd: s.work, write: true });
      const id = sid(first.text);
      const [r1, r2] = await Promise.all([A.call(expose, { prompt: "x", cwd: s.root, session_id: id }), B.call(expose, { prompt: "x", cwd: s.work, write: true })]);
      assert.ok(Math.max(r1.ms, r2.ms) >= 2 * MS - 50);
    });
    await t.test("no lock left", () => assert.deepEqual(locksLeft(), []));
  });
}
