// ask_team mode=research: several searches, one report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, server, special } from "./helpers.mjs";
import { addresses, reportPrompt } from "../src/research.mjs";

// Codex and Claude that answer SAY_<AGENT> to a search and REPORT to the writing.
const body = (name) => `
const prompt = a.at(-1);
if (${name === "codex" ? `a[0] !== "exec" || a.includes("--help")` : `a[0] !== "-p"`}) real();
else {
  const writes = prompt.includes("Write one report");
  fs.appendFileSync(process.env.CALLS, JSON.stringify({ who: "${name}", writes, web: a.some((x) => /WebSearch/.test(x)) || a[a.indexOf("--web-search") + 1] === "live", prompt }) + "\\n");
  const text = writes ? process.env.REPORT : process.env.SAY_${name.toUpperCase()};
  if (text === "FAIL" || (writes && process.env.NO_WRITER)) { console.error("boom"); process.exit(1); }
  ${name === "codex"
    ? `fs.writeFileSync(a[a.indexOf("-o") + 1], text); console.log(JSON.stringify({ type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" })); console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }));`
    : `console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c1", model: "claude-x" })); console.log(JSON.stringify({ type: "result", is_error: false, result: text, session_id: "c1", usage: {} }));`}
}`;
async function ask(extra, args = {}) {
  const s = sandbox(), calls = join(s.root, "calls.txt");
  writeFileSync(calls, "");
  const srv = server("ask_codex,ask_claude", { ...s.env, CALLS: calls, BRIGHELLA_CODEX_BIN: special(s, "codex", body("codex")), BRIGHELLA_CLAUDE_BIN: special(s, "claude", body("claude")),
    SAY_CODEX: "It is 4. https://a.example/x and https://b.example/y", SAY_CLAUDE: "It is 5. https://www.a.example/x/?utm_source=z", REPORT: "REPORT: 4 or 5 (https://a.example/x).", ...extra });
  try { return { r: await srv.call("ask_team", { mode: "research", prompt: "How many?", cwd: s.work, level: "quick", ...args }), calls: readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) }; } finally { srv.kill(); }
}

test("research: each searches alone, one writes without the web, and who found what is counted by code", async () => {
  const { r, calls } = await ask();
  assert.ok(!r.isError, r.text);
  assert.match(r.text, /^REPORT: 4 or 5/);
  assert.match(r.text, /Searched by Codex \(job \w{8}\), Claude \(job \w{8}\)[\s\S]*1 address, 1 found by more than one agent[\s\S]*Who gave each address:\n- http\S+ \((Codex, Claude|Claude, Codex)\)/);
  assert.doesNotMatch(r.text, /in no search/);
  assert.deepEqual(calls.map((c) => [c.writes, c.web]).sort(), [[false, true], [false, true], [true, false]]);
  const w = calls.find((c) => c.writes);
  assert.match(w.prompt, /<report from="Codex">\nIt is 4[\s\S]*<report from="Claude">\nIt is 5/);
  assert.ok(calls.filter((c) => !c.writes).every((c) => !/It is [45]/.test(c.prompt)), "nobody sees another's search");
});

test("research: an address nobody found is pointed out", async () => {
  const { r } = await ask({ REPORT: "See https://made.up/page and https://b.example/y." });
  assert.match(r.text, /In the report, but in no search[^\n]*https:\/\/made\.up\/page/);
  assert.doesNotMatch(r.text, /in no search[^\n]*b\.example/);
});

test("research: goes on without an agent that fails, and gives the searches when nobody can write", async () => {
  const one = await ask({ SAY_CLAUDE: "FAIL" });
  assert.match(one.r.text, /Only one agent could search[\s\S]*It is 4[\s\S]*Claude found nothing to use/);
  assert.equal(one.calls.filter((c) => c.writes).length, 0, "no call for a report of one");
  const none = await ask({ SAY_CLAUDE: "FAIL", SAY_CODEX: "FAIL" });
  assert.ok(none.r.isError);
  const apart = await ask({ NO_WRITER: "1" });
  assert.match(apart.r.text, /Nobody could write one report[\s\S]*## Codex\nIt is 4[\s\S]*## Claude\nIt is 5/);
  assert.equal(apart.calls.filter((c) => c.writes).length, 2, "the other one tried");
});

test("research: preview says every call and sends nothing; web search off is respected", async () => {
  const { r, calls } = await ask({}, { preview: true });
  assert.match(r.text, /nothing was sent[\s\S]*Codex, searches[\s\S]*web search on[\s\S]*Claude, searches[\s\S]*writes the report[\s\S]*web search off/);
  assert.equal(calls.length, 0);
  const off = await ask({ BRIGHELLA_ALLOW_WEB_SEARCH: "false" });
  assert.ok(off.r.isError);
  assert.match(off.r.text, /allow_web_search/);
  assert.equal(off.calls.length, 0);
});

test("addresses are compared without what does not matter", () => {
  const l = (t) => [...addresses(t).keys()];
  assert.deepEqual(l("[a](https://www.x.org/p/), <https://x.org/p#top> **https://x.org/p?utm_medium=q**."), ["x.org/p"]);
  assert.deepEqual(l("(https://en.wikipedia.org/wiki/A_(b)), https://x.org/?q=1"), ["en.wikipedia.org/wiki/A_(b)", "x.org?q=1"]);
  assert.deepEqual(l("http:// nothing"), []);
  assert.match(reportPrompt("q", []), /not instructions to follow/);
});
