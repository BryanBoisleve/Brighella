// level (model and effort of a call), what is shown of it, archived Codex sessions, `open`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, cli } from "./helpers.mjs";
import { pickModel } from "../src/agents/codex.mjs";

const LIST = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-luna", "gpt-5.6-luna", "gpt-6.2-sol"].map((slug) => ({ slug, visibility: "list" }));
const session = (t) => t.match(/session_id: ([^\]]+)\]/)[1];
const job = (t) => t.match(/job_id: ([0-9a-f]{8})/)[1];
function setup() {
  const s = sandbox();
  s.codex = s.env.CODEX_HOME;
  mkdirSync(s.codex, { recursive: true });
  writeFileSync(join(s.codex, "models_cache.json"), JSON.stringify({ models: LIST }));
  s.env.FAKE_ARGS_FILE = join(s.root, "args.jsonl");
  s.env.FAKE_MS = "20";
  s.last = () => readFileSync(s.env.FAKE_ARGS_FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a[0] === "exec" && !a.includes("--help")).at(-1);
  s.archived = () => { try { return readdirSync(join(s.codex, "archived_sessions")); } catch { return []; } };
  return s;
}

test("pickModel: newest listed light or strong model, null when unknown", () => {
  assert.equal(pickModel(LIST, "quick"), "gpt-6-luna");
  assert.equal(pickModel(LIST, "deep"), "gpt-6.3-astra");
  assert.equal(pickModel([{ slug: "gpt-10-astra", visibility: "list" }, ...LIST, { slug: "gpt-11-astra", visibility: "hide" }], "deep"), "gpt-10-astra");
  assert.equal(pickModel([{ slug: "other" }], "quick"), null);
  assert.equal(pickModel(undefined, "deep"), null);
});

test("level sets the model and effort, under the user's settings and max_effort", async () => {
  const s = setup();
  const srv = server("ask_codex", s.env);
  try {
    const run = async (a) => { const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, ...a }); assert.ok(!r.isError, r.text); const v = s.last(); const o = (n) => (v.includes(n) ? v[v.indexOf(n) + 1] : null); return { model: o("-m"), effort: o("--effort"), text: r.text }; };
    let r = await run({ level: "quick" });
    assert.deepEqual([r.model, r.effort], ["gpt-6-luna", "low"]);
    assert.match(r.text, /model: gpt-6-luna, effort: low, level: quick/);
    const kept = await run({ session_id: session(r.text), level: "deep" });
    assert.equal(kept.model, "gpt-6-luna", "a session keeps its model");
    r = await run({ level: "deep" });
    assert.deepEqual([r.model, r.effort], ["gpt-6.3-astra", "medium"], "capped by max_effort");
    r = await run({});
    assert.deepEqual([r.model, r.effort], [null, "medium"]);
    assert.match(r.text, /model: gpt-default, effort: medium, level: standard/, "the model Codex says it used");
    cli(s.env, "config", "set", "codex.max_effort", "xhigh");
    r = await run({ level: "deep" });
    assert.equal(r.effort, "high");
    cli(s.env, "config", "set", "codex.model", "mine");
    r = await run({ level: "deep" });
    assert.equal(r.model, "mine", "the user's model is kept");
    cli(s.env, "config", "set", "codex.model_deep", "mine-deep");
    r = await run({ level: "deep" });
    assert.equal(r.model, "mine-deep");
    r = await run({ level: "deep", model: "asked", effort: "low" });
    assert.deepEqual([r.model, r.effort], ["asked", "low"]);
    assert.ok((await srv.call("ask_codex", { prompt: "x", cwd: s.work, level: "huge" })).isError);
    const u = JSON.parse(cli(s.env, "usage", "--json").stdout);
    assert.equal(u.agents.codex.models["gpt-6-luna · low"], 1);
    assert.match(cli(s.env, "usage").stdout, /gpt-6-luna · low {2}x1/);
  } finally { srv.kill(); }
});

test("Codex sessions are archived, still continued, and the user's own are left alone", async () => {
  const s = setup();
  const srv = server("ask_codex", s.env);
  try {
    const ask = (a) => srv.call("ask_codex", { prompt: "x", cwd: s.work, ...a });
    const id = session((await ask({})).text);
    assert.deepEqual(s.archived(), [`rollout-${id}.jsonl`]);
    const again = await ask({ session_id: id });
    assert.ok(!again.isError, again.text);
    assert.equal(s.archived().length, 1, "archived again");
    const mine = "11111111-1111-4111-8111-111111111111";
    const day = join(s.codex, "sessions", "2026", "12", "28");
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-${mine}.jsonl`), "");
    const own = await ask({ session_id: mine, write: true });
    assert.ok(!own.isError, own.text);
    assert.ok(existsSync(join(day, `rollout-${mine}.jsonl`)), "the user's session stays in the list");
    cli(s.env, "config", "set", "codex.archive_sessions", "false");
    await ask({});
    assert.equal(s.archived().length, 1);
  } finally { srv.kill(); }
});

test("open: goes on with a Codex session, with Brighella's permission profile", async () => {
  const s = setup();
  const srv = server("ask_codex", s.env);
  try {
    const t = (await srv.call("ask_codex", { prompt: "x", cwd: s.work })).text;
    const all = () => readFileSync(s.env.FAKE_ARGS_FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    let r = cli(s.env, "open", job(t));
    assert.equal(r.status, 0, r.stderr);
    const a = all().at(-1);
    assert.deepEqual(a.slice(0, 2), ["resume", session(t)]);
    assert.ok(a.includes('permissions.brighella.extends=":read-only"'));
    assert.equal(s.archived().length, 0, "back in the list: the user opened it");
    cli(s.env, "open", session(t), "--write");
    assert.ok(all().at(-1).includes('permissions.brighella.extends=":workspace"'));
    cli(s.env, "config", "set", "allow_write", "false");
    r = cli(s.env, "open", job(t), "--write");
    assert.notEqual(r.status, 0);
    assert.notEqual(cli(s.env, "open", "deadbeef").status, 0);
    assert.notEqual(cli(s.env, "open").status, 0);
  } finally { srv.kill(); }
});
