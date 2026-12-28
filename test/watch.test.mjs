// The watch page's buttons: who may press them, replay, apply, undo, ranking, notifications.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { sandbox, server, cli, sleep, jobId, BIN } from "./helpers.mjs";
import { notifyCommand } from "../src/notify.mjs";

async function watching(s, f) {
  const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 200 && !/\?t=\w+\n/.test(out); i++) await sleep(50);
    const [, base, t] = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/);
    const raw = (path, o) => fetch(`${base}/api/${path}`, o);
    const get = async (path) => (await raw(path, { headers: { "x-brighella-token": t } })).json();
    const post = async (path, body) => (await raw(path, { method: "POST", headers: { origin: base, "x-brighella-token": t }, body: body && JSON.stringify(body) })).json();
    return await f({ base, t, raw, get, post });
  } finally { w.kill(); }
}
const commit = (cwd) => { writeFileSync(join(cwd, "a.txt"), "one\n"); for (const c of [["init", "-q"], ["config", "core.autocrlf", "false"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) assert.equal(spawnSync("git", c, { cwd }).status, 0); };

test("apply and undo a patch; refused when the file has changed, and for a job without a patch", async () => {
  const s = sandbox();
  commit(s.work);
  const srv = server("ask_codex", { ...s.env, FAKE_WRITE: "a.txt", FAKE_WRITE_CONTENT: "two\n" });
  try {
    const r = await srv.call("ask_codex", { prompt: "change a", cwd: s.work, patch: true }), id = jobId(r.text);
    const read = jobId((await srv.call("ask_codex", { prompt: "read", cwd: s.work })).text);
    const file = () => readFileSync(join(s.work, "a.txt"), "utf8");
    writeFileSync(join(s.work, "a.txt"), "one\n"); // the fake CLI also writes during a read-only call
    await watching(s, async ({ base, t, raw, get, post }) => {
      // Reading takes the token; an action also takes the header and our own origin.
      const ok = { origin: base, "x-brighella-token": t };
      for (const headers of [{}, { origin: base }, { "x-brighella-token": t }, { ...ok, origin: "http://evil.example" }, { ...ok, "x-brighella-token": "0".repeat(32) }])
        assert.equal((await raw(`apply?id=${id}&t=${t}`, { method: "POST", headers })).status, 403);
      assert.equal((await raw(`apply?id=${id}&t=${t}`)).status, 404, "never with GET");
      assert.equal(file(), "one\n");

      const job = async () => (await get("state")).jobs.find((j) => j.id === id);
      assert.ok((await job()).patch);
      assert.match(await (await raw(`patch?id=${id}&t=${t}`)).text(), /-one\n\+two/);
      assert.match((await post(`apply?id=${id}`)).result, /^Applied: 1 file in /);
      assert.equal(file(), "two\n");
      assert.ok((await job()).applied);
      assert.match((await post(`apply?id=${id}`)).error, /already applied/);
      assert.match((await post(`undo?id=${id}`)).result, /^Undone/);
      assert.equal(file(), "one\n");
      writeFileSync(join(s.work, "a.txt"), "mine\n");
      assert.match((await post(`apply?id=${id}`)).error, /does not apply[\s\S]*Nothing was modified/);
      assert.equal(file(), "mine\n");
      assert.match((await post(`apply?id=${read}`)).error, /no patch/);
      assert.equal((await raw("apply?id=../../x", { method: "POST", headers: ok })).status, 400);
    });
  } finally { srv.kill(); }
});

test("replay: previewed, then run with another agent, never writing in the folder", async () => {
  const s = sandbox();
  commit(s.work);
  Object.assign(s.env, { FAKE_WRITE: "new.txt", FAKE_ARGS_FILE: join(s.root, "args.jsonl"), FAKE_MS: "30" });
  const srv = server("ask_codex", s.env);
  try {
    const id = jobId((await srv.call("ask_codex", { prompt: "make new", cwd: s.work, write: true, model: "gpt-x" })).text);
    const req = join(s.state, "jobs", `${id}.req.json`);
    if (process.platform !== "win32") assert.equal(statSync(req).mode & 0o777, 0o600);
    spawnSync("git", ["clean", "-fdq"], { cwd: s.work });
    await watching(s, async ({ get, post }) => {
      const d = await get(`job?id=${id}`);
      assert.equal(d.request.prompt, "make new");
      assert.ok(d.events.some((e) => /running: ls -la/.test(e.text)) && d.events.at(-1).text === "done");
      const p = await post(`replay?id=${id}&agent=claude&level=quick&preview=1`);
      assert.match(p.text, /nothing was sent[\s\S]*## Claude\nmodel: haiku[\s\S]*throwaway copy/);
      const { id: again } = await post(`replay?id=${id}&agent=claude&level=quick`);
      let j;
      for (let i = 0; i < 200; i++) { j = (await get("state")).jobs.find((x) => x.id === again); if (j && j.status !== "running") break; await sleep(50); }
      assert.deepEqual([j.status, j.agent, j.mode, j.level], ["done", "claude", "patch", "quick"], j.error);
      assert.ok(!existsSync(join(s.work, "new.txt")));
      const claude = readFileSync(s.env.FAKE_ARGS_FILE, "utf8").split("\n").filter((l) => l.startsWith('["-p"')).at(-1);
      assert.ok(!claude.includes("gpt-x"), "a model of the first agent is not passed on");
      cli(s.env, "config", "set", "keep_prompts", "false");
    });
    const off = jobId((await srv.call("ask_codex", { prompt: "secret plan", cwd: s.work })).text);
    assert.ok(!readdirSync(join(s.state, "jobs")).includes(`${off}.req.json`));
    await watching(s, async ({ post }) => assert.match((await post(`replay?id=${off}`)).error, /not on this machine/));
  } finally { srv.kill(); }
});

test("bench, memory and relay from the page; a test command cannot come from it", async () => {
  const s = sandbox();
  commit(s.work);
  const srv = server("ask_codex,ask_claude", s.env);
  try {
    const id = jobId((await srv.call("ask_codex", { prompt: "Where is the cache?", cwd: s.work })).text);
    const relay = jobId((await srv.call("ask_team", { mode: "relay", prompt: "Add a search box", cwd: s.work, approve_plan: true })).text);
    await watching(s, async ({ base, t, raw, get, post }) => {
      for (const path of ["resume", "bench/add", "bench/run", "bench/remove", "memory", "memory/decide"])
        for (const headers of [{ "x-brighella-token": t }, { origin: base }, { origin: "http://evil.example", "x-brighella-token": t }])
          assert.equal((await raw(`${path}?id=${id}&t=${t}`, { method: "POST", headers, body: "{}" })).status, 403, path);
      assert.match((await post("bench/run", "x".repeat(400_000))).error, /too long/);
      assert.match((await raw("memory", { method: "POST", headers: { origin: base, "x-brighella-token": t }, body: "{" }).then((r) => r.json())).error, /bad request/);

      assert.match((await post(`bench/add?id=${id}`, { name: "cache", expect: ["names a file"], test: "touch pwned", protect: ["x"] })).result, /Kept as "cache"/);
      const task = JSON.parse(readFileSync(join(s.config, "bench", "cache.json"), "utf8"));
      assert.equal(task.test, undefined);
      assert.deepEqual(task.expect, ["names a file"]);
      const plan = await post("bench/plan", { agents: ["codex"] });
      assert.deepEqual([plan.tasks, plan.agents, plan.calls], [["cache"], ["Codex"], 1]);
      assert.match((await post("bench/plan", { agents: ["nobody"] })).error, /nobody/);
      const run = await post("bench/run", { agents: ["codex"] });
      const ended = async (x) => { for (let i = 0; i < 200; i++) { const j = (await get("state")).jobs.find((y) => y.id === x); if (j && j.status !== "running") return j.status; await sleep(50); } };
      assert.equal(await ended(run.id), "done");

      const { key, dir } = (await get("state")).projects[0];
      assert.equal((await post("memory", { project: key, text: "Run npm test." })).text, "Run npm test.");
      assert.equal((await get(`memory?project=${key}`)).dir, dir);
      assert.match((await post("memory", { project: key, text: `sk-${"a".repeat(30)}` })).error, /key or a token/);
      assert.match((await post("memory", { project: "../../x", text: "no" })).error, /unknown project/);

      assert.equal((await get("state")).jobs.find((j) => j.id === relay).resumable, true);
      const r = await get(`relay?id=${relay}`);
      assert.equal(r.next.n, 2);
      assert.equal((await post(`resume?id=${relay}`, { note: "small", plan: "My own plan" })).id, relay);
      assert.equal(await ended(relay), "done");
      assert.match((await post(`resume?id=${relay}`, {})).error, /./);
      assert.equal((await post("bench/remove", { name: "cache" })).ok, true);
      assert.equal(existsSync(join(s.config, "bench", "cache.json")), false);
    });
  } finally { srv.kill(); }
});

test("the page: strict policy, nothing from outside, no inline handlers", async () => {
  const s = sandbox();
  await watching(s, async ({ base, t }) => {
    const r = await fetch(`${base}/?t=${t}`), csp = r.headers.get("content-security-policy"), html = await r.text();
    assert.match(csp, /default-src 'none'/);
    const nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
    assert.ok(html.includes(`<script nonce="${nonce}">`) && html.includes(`<style nonce="${nonce}">`));
    assert.ok(!/__(NONCE|TOKEN|VERSION)__/.test(html));
    assert.ok(!/\son\w+=|\sstyle=|https?:\/\//.test(html));
  });
});

test("ranking: races, juries, verdicts and criteria, per agent and model", () => {
  const s = sandbox();
  cli(s.env, "config", "list");
  const now = new Date().toISOString(), log = (o) => JSON.stringify({ ts: now, level: "info", ...o });
  mkdirSync(s.state, { recursive: true });
  writeFileSync(join(s.state, "brighella.log"), [
    log({ event: "contest", kind: "jury", winner: "codex", entrants: [{ agent: "codex", model: "m1" }, { agent: "claude", model: "m2" }] }),
    log({ event: "contest", kind: "race", winner: "codex", entrants: [{ agent: "codex", model: "m1" }, { agent: "claude", model: "m2" }] }),
    log({ event: "verdict", agent: "claude", model: "m2", verdict: "KEEP" }), log({ event: "verdict", agent: "claude", model: "m2", verdict: "nonsense" }),
    log({ event: "expect", agent: "claude", model: "m2", met: 2, total: 3 }), log({ event: "apply", agent: "codex", model: "m1" }), log({ event: "undo", agent: "codex", model: "m1" }),
  ].join("\n") + "\n");
  const r = JSON.parse(cli(s.env, "usage", "--json").stdout).ranking;
  assert.deepEqual(r.map((x) => [x.agent, x.model, x.wins, x.contests, x.keep, x.met, x.criteria, x.applied]), [["codex", "m1", 2, 2, 0, 0, 0, 0], ["claude", "m2", 0, 2, 1, 2, 3, 0]]);
});

test("notifications name the agent, never the task, and pass text as arguments", () => {
  const [bin, args] = notifyCommand("Brighella", 'x" & do shell script "id', "darwin");
  assert.equal(bin, "osascript");
  assert.equal(args.at(-1), 'x" & do shell script "id');
  assert.ok(!args.slice(0, -1).some((x) => x.includes("shell script")));
  assert.equal(notifyCommand("a", "b", "linux")[0], "notify-send");
  const [ps, a, env] = notifyCommand("Brighella", "codex: done $(calc)", "win32");
  assert.match(ps, /powershell\.exe$/);
  assert.equal(env.BRIGHELLA_NOTE_BODY, "codex: done $(calc)");
  assert.ok(!Buffer.from(a.at(-1), "base64").toString("utf16le").includes("calc"));
});

test("Windows: the notification really goes through PowerShell", { skip: process.platform !== "win32" }, async () => {
  const [bin, args, env] = notifyCommand("Brighella", "codex: done after 2 min", "win32");
  const r = spawnSync(bin, args, { env: { ...process.env, ...env }, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  // And the way a job starts it: on its own, without a window.
  const code = await new Promise((done) => spawn(bin, args, { env: { ...process.env, ...env }, stdio: "ignore", detached: true, windowsHide: true }).on("exit", done).on("error", done));
  assert.equal(code, 0);
});
