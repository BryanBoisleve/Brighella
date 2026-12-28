import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, server } from "./helpers.mjs";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";

const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } };

for (const [expose, agent] of [["ask_codex", "codex"], ["ask_claude", "claude"], ["ask_gemini", "gemini"]]) {
  test(`${expose}: handshake, tools, refusals`, async () => {
    const s = sandbox();
    const srv = server(expose, s.env);
    try {
      const i = await srv.request("initialize", init).promise;
      assert.equal(i.result.serverInfo.name, "brighella");
      const tools = (await srv.request("tools/list").promise).result.tools.map((t) => t.name);
      assert.deepEqual(tools, [expose, "ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"]);
      assert.match(i.result.instructions, /ask_all/);
      const other = expose === "ask_codex" ? "ask_claude" : "ask_codex";
      assert.ok((await srv.request("tools/call", { name: other, arguments: {} }).promise).error, "the other agent's tool is not exposed");
      const noPrompt = await srv.call(expose, { cwd: s.work });
      assert.ok(noPrompt.isError && /prompt is required/.test(noPrompt.text));
      const badCwd = await srv.call(expose, { prompt: "x", cwd: "relative/path" });
      assert.ok(badCwd.isError && /cwd must be an absolute path/.test(badCwd.text));
      const effort = await srv.call(expose, { prompt: "x", cwd: s.work, effort: "xhigh" });
      assert.ok(effort.isError && /above max_effort/.test(effort.text), "effort above max_effort is refused");
      const ok = await srv.call(expose, { prompt: "x", cwd: s.work });
      assert.ok(!ok.isError, ok.text);
      assert.match(ok.text, { codex: /^fait/, claude: /^done/, gemini: /^gemini-done/ }[agent]);
      assert.match(ok.text, /\[session_id: [0-9a-f-]{36}\]/);
      assert.match(ok.text, /tokens: /);
    } finally { srv.kill(); }
  });
}

test("nested calls are refused (loop guard)", async () => {
  const s = sandbox();
  const srv = server("ask_claude", s.env, { BRIGHELLA_DEPTH: "1" });
  try {
    const r = await srv.call("ask_claude", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && /nested call/.test(r.text), r.text);
  } finally { srv.kill(); }
});

test("one server can expose several agents", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_gemini", s.env);
  try {
    const tools = (await srv.request("tools/list").promise).result.tools.map((t) => t.name);
    assert.deepEqual(tools, ["ask_codex", "ask_gemini", "ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"]);
    const [a, b] = await Promise.all([srv.call("ask_codex", { prompt: "x", cwd: s.work }), srv.call("ask_gemini", { prompt: "x", cwd: s.work })]);
    assert.match(a.text, /^fait/);
    assert.match(b.text, /^gemini-done/);
    assert.ok((await srv.request("tools/call", { name: "ask_claude", arguments: {} }).promise).error, "a tool that is not exposed is refused");
  } finally { srv.kill(); }
});

test("serve --self publishes the other agents that are installed now", async () => {
  const s = sandbox();
  const { spawn } = await import("node:child_process");
  const { BIN } = await import("./helpers.mjs");
  const list = (env, self) => new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, "serve", "--self", self], { env, stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    p.stdout.on("data", (d) => { buf += d; const l = buf.split("\n").find((x) => x.includes('"id":1')); if (l) { p.kill(); resolve(JSON.parse(l).result.tools.map((t) => t.name)); } });
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
  });
  assert.deepEqual(await list(s.env, "claude"), ["ask_codex", "ask_gemini", "ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"]);
  assert.deepEqual(await list(s.env, "gemini"), ["ask_codex", "ask_claude", "ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"]);
  // Antigravity not installed: its tool is not offered.
  assert.deepEqual(await list({ ...s.env, BRIGHELLA_GEMINI_BIN: join(s.root, "missing-agy") }, "claude"), ["ask_codex", "ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"]);
});

test("ask_all asks several agents in parallel, read-only, one section each", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_claude,ask_gemini", { ...s.env, FAKE_MS: "2000" });
  try {
    const r = await srv.call("ask_all", { prompt: "x", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /## Codex \(job [0-9a-f]{8}, \d+ s\)\nfait[\s\S]*## Claude \(job [0-9a-f]{8}, \d+ s\)\ndone[\s\S]*## Gemini \(job [0-9a-f]{8}, \d+ s\)\ngemini-done/);
    assert.equal((r.text.match(/\[session_id: /g) || []).length, 3);
    // Measured on a second call: the first one also probes each CLI's options once.
    const again = await srv.call("ask_all", { prompt: "x", cwd: s.work });
    assert.ok(again.ms < 2 * 2000, `in parallel (${again.ms} ms; one after the other would take over 6000)`);
    const some = await srv.call("ask_all", { prompt: "x", cwd: s.work, agents: ["ask_gemini"] });
    assert.doesNotMatch(some.text, /## Codex/);
    const w = await srv.call("ask_all", { prompt: "x", cwd: s.work, write: true });
    assert.ok(w.isError && /read-only/.test(w.text));
  } finally { srv.kill(); }
});

test("ask_all: one agent failing does not hide the others", async () => {
  const s = sandbox();
  const srv = server("ask_codex,ask_gemini", { ...s.env, BRIGHELLA_GEMINI_BIN: join(s.root, "missing-agy") });
  try {
    const r = await srv.call("ask_all", { prompt: "x", cwd: s.work });
    assert.match(r.text, /## Codex \(job [0-9a-f]{8}, \d+ s\)\nfait/);
    assert.match(r.text, /## Gemini \(failed[^)]*\)\nagy not found/);
  } finally { srv.kill(); }
});

test("review_job: another agent reviews the diff of a write call, read-only", async () => {
  const { spawnSync } = await import("node:child_process");
  const s = sandbox();
  const g = (...a) => spawnSync("git", a, { cwd: s.work, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  g("init", "-q"); writeFileSync(join(s.work, "a.txt"), "one\n"); g("add", "-A"); g("commit", "-qm", "init");
  const argsFile = join(s.root, "args.jsonl");
  const srv = server("ask_codex,ask_claude", { ...s.env, FAKE_WRITE: "new.txt", FAKE_ARGS_FILE: argsFile });
  try {
    const w = await srv.call("ask_codex", { prompt: "x", cwd: s.work, write: true });
    const id = w.text.match(/job_id: ([0-9a-f]{8})/)[1];
    const r = await srv.call("review_job", { job_id: id, focus: "security" });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^Review by Claude of job [0-9a-f]{8} \(written by codex\)/);
    const claudeCall = JSON.parse(readFileSync(argsFile, "utf8").trim().split("\n").filter((l) => l.startsWith('["-p"')).pop());
    const prompt = claudeCall[claudeCall.length - 1];
    assert.match(prompt, /Focus: security/);
    assert.match(prompt, /\+written by fake codex/, "the diff includes the new file");
    assert.match(prompt, /KEEP, FIX or DISCARD/);
    assert.equal(claudeCall[claudeCall.indexOf("--permission-mode") + 1], "manual", "the reviewer runs read-only");
    const ro = await srv.call("ask_codex", { prompt: "x", cwd: s.work });
    const roId = ro.text.match(/job_id: ([0-9a-f]{8})/)[1];
    const bad = await srv.call("review_job", { job_id: roId });
    assert.ok(bad.isError && /nothing to review/.test(bad.text));
  } finally { srv.kill(); }
});
