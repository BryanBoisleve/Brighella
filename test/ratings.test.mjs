// The user's ratings and the bench over time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cli, jobId, sandbox, server } from "./helpers.mjs";
import { benchHistory } from "../src/bench.mjs";

const stats = (s) => JSON.parse(cli(s.env, "usage", "--json").stdout).ranking;

test("rate: the user's word replaces the automatic one, can be changed and taken back, and outlives the job", async () => {
  const s = sandbox(), srv = server("ask_codex", s.env);
  let id;
  try { id = jobId((await srv.call("ask_codex", { prompt: "do x", cwd: s.work })).text); } finally { srv.kill(); }
  const log = join(s.state, "brighella.log"), add = (o) => appendFileSync(log, JSON.stringify({ ts: new Date().toISOString(), level: "info", ...o }) + "\n");
  const { model } = JSON.parse(readFileSync(join(s.state, "jobs", `${id}.json`), "utf8"));
  add({ event: "verdict", agent: "codex", model, job: id, verdict: "FIX" });
  add({ event: "expect", agent: "codex", model, job: id, met: 1, total: 2 });
  add({ event: "verdict", agent: "codex", model, job: "0000000a", verdict: "KEEP" });
  const mine = () => { const r = stats(s).find((x) => x.agent === "codex"); return [r.good, r.bad, r.passed, r.judged]; };
  assert.deepEqual(mine(), [0, 0, 1, 3]);
  assert.match(cli(s.env, "rate", id, "good").stdout, /rated good/);
  assert.deepEqual(mine(), [1, 0, 2, 2], "one opinion for that job, the user's");
  assert.equal(cli(s.env, "rate", id, "bad").status, 0);
  assert.deepEqual(mine(), [0, 1, 1, 2]);
  assert.match(cli(s.env, "usage").stdout, /rated by you: 0 good, 1 bad/);
  assert.equal(cli(s.env, "rate", id, "clear").status, 0);
  assert.deepEqual(mine(), [0, 0, 1, 3]);
  // An opinion from before the period does not hide a review made during it.
  const old = join(s.state, "ratings.jsonl"), kept = readFileSync(old, "utf8");
  writeFileSync(old, `${JSON.stringify({ ts: "2020-01-01T00:00:00Z", job: id, agent: "codex", model, rating: "bad" })}\n`);
  assert.deepEqual(mine(), [0, 0, 1, 3]);
  writeFileSync(old, kept);
  assert.match(cli(s.env, "rate", id, "great").stderr, /one of good, bad, clear/);
  assert.match(cli(s.env, "rate", "ffffffff", "good").stderr, /Unknown job/);
  assert.match(cli({ ...s.env, BRIGHELLA_DEPTH: "1" }, "rate", id, "good").stderr, /an agent cannot rate/);
  appendFileSync(join(s.state, "ratings.jsonl"), "{half a line\n");
  assert.deepEqual(mine(), [0, 0, 1, 3]);
});

test("rate: a group is refused, with the jobs to rate instead", () => {
  const s = sandbox();
  mkdirSync(join(s.state, "jobs"), { recursive: true });
  writeFileSync(join(s.state, "jobs", "000000aa.json"), JSON.stringify({ id: "000000aa", agent: "ask_all", kind: "ask_all", status: "done", children: ["000000ab"] }));
  writeFileSync(join(s.state, "jobs", "000000ac.json"), JSON.stringify({ id: "000000ac", agent: "codex", status: "failed" }));
  assert.match(cli(s.env, "rate", "000000aa", "good").stderr, /several agents[\s\S]*000000ab/);
  assert.match(cli(s.env, "rate", "000000ac", "good").stderr, /only a finished job/);
});

test("three ratings for two agents are enough for ask_auto to choose", async () => {
  const s = sandbox();
  mkdirSync(s.state, { recursive: true });
  const lines = [];
  for (const [agent, rating] of [["claude", "good"], ["codex", "bad"]]) for (let i = 0; i < 3; i++) lines.push(JSON.stringify({ ts: new Date().toISOString(), job: `${agent === "codex" ? "a" : "b"}000000${i}`, agent, model: null, rating }));
  writeFileSync(join(s.state, "ratings.jsonl"), lines.join("\n") + "\n");
  const srv = server("ask_codex,ask_claude", s.env);
  try { assert.match((await srv.call("ask_auto", { prompt: "x", cwd: s.work, preview: true })).text, /Chosen: Claude \(your ratings[^)]*Claude 3\/3, Codex 0\/3/); } finally { srv.kill(); }
});

test("bench history: an agent is compared with itself on the same tasks only", () => {
  const r = (id, ts, task, pass, model = "m1", agent = "codex") => ({ id, ts: `2026-12-${ts}T10:00:00Z`, task, pass, model, agent });
  const [h, ...rest] = benchHistory([r("1", "01", "a", false), r("1", "01", "b", true), r("2", "05", "a", true), r("3", "09", "a", true, "m2"), r("3", "09", "b", true, "m2"), r("3", "09", "c", false, "m2"), r("4", "12", "a", true, "m2"), r("4", "12", "b", false, "m2")]);
  assert.equal(rest.length, 0);
  assert.deepEqual(h.tasks, ["a", "b"]);
  assert.deepEqual(h.points.map((p) => [p.run, p.pass, p.n, p.models[0]]), [["1", 1, 2, "m1"], ["3", 2, 2, "m2"], ["4", 1, 2, "m2"]]);
  assert.equal(h.others, 1, "the run without b is not compared");
  assert.deepEqual(benchHistory([]), []);
});
