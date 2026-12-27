import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, server } from "./helpers.mjs";

const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } };

for (const [expose, agent] of [["ask_codex", "codex"], ["ask_claude", "claude"], ["ask_gemini", "gemini"]]) {
  test(`${expose}: handshake, tools, refusals`, async () => {
    const s = sandbox();
    const srv = server(expose, s.env);
    try {
      const i = await srv.request("initialize", init).promise;
      assert.equal(i.result.serverInfo.name, "brighella");
      const tools = (await srv.request("tools/list").promise).result.tools.map((t) => t.name);
      assert.deepEqual(tools, [expose, "ask_panel", "ask_swarm", "list_jobs", "get_job"]);
      assert.match(i.result.instructions, /ask_panel/);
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
    assert.deepEqual(tools, ["ask_codex", "ask_gemini", "ask_panel", "ask_swarm", "list_jobs", "get_job"]);
    const [a, b] = await Promise.all([srv.call("ask_codex", { prompt: "x", cwd: s.work }), srv.call("ask_gemini", { prompt: "x", cwd: s.work })]);
    assert.match(a.text, /^fait/);
    assert.match(b.text, /^gemini-done/);
    assert.ok((await srv.request("tools/call", { name: "ask_claude", arguments: {} }).promise).error, "a tool that is not exposed is refused");
  } finally { srv.kill(); }
});
