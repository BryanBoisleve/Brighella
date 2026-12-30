// "Use my tools" in the chat: the user's MCP servers and skills, for every AI, through the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { sandbox, sleep, special, BIN } from "./helpers.mjs";
import { claudeList, frontmatter, skillFile, tomlServers } from "../src/my-tools.mjs";
import { vibeConfig } from "../src/agents/mistral.mjs";
import { sessionSettings } from "../src/agents/gemini.mjs";
import claude from "../src/agents/claude.mjs";
import codex from "../src/agents/codex.mjs";
import copilot from "../src/agents/copilot.mjs";
import grok from "../src/agents/grok.mjs";

const win = process.platform === "win32";

test("servers written in TOML, in both forms", () => {
  assert.deepEqual(tomlServers('model = "x"\n[mcp_servers.a]\ncommand = "npx" # why\nargs = [\n  "-y", # yes\n  \'p\',\n]\n[mcp_servers.a.env]\nK = "v#1"\n[other]\ncommand = "no"\n[mcp_servers."b c"]\nurl = "https://h"\nheaders = { "A-B" = "c", D = "e" }\nenabled = false\n'),
    [{ name: "a", command: "npx", args: ["-y", "p"], env: { K: "v#1" } }, { name: "b c", url: "https://h", headers: { "A-B": "c", D: "e" }, enabled: false }]);
  assert.deepEqual(tomlServers('[[mcp_servers]]\nname = "a"\nurl = "http://b"\n[mcp_servers.headers]\nK = "v"\n[[mcp_servers]]\nname = "c"\ncommand = ["d", "e"]\n'), [{ name: "a", url: "http://b", headers: { K: "v" } }, { name: "c", command: ["d", "e"] }]);
  assert.deepEqual(tomlServers("[mcp_servers.x]\nargs = [ \nbroken"), [{ name: "x" }]);
});

test("the servers Claude Code is signed in to, and a skill's header", () => {
  assert.deepEqual(claudeList("Checking MCP server health\u2026\n\nclaude.ai Gmail: https://x/y - \u2714 Connected\nplugin:a:b: https://z (HTTP) - ! Needs authentication\nlocal: npx - y - \u2718 Failed to connect \u2014 CLOSED: gone\n"),
    [{ name: "claude.ai Gmail", ok: true, state: "Connected" }, { name: "plugin:a:b", ok: false, state: "Needs authentication" }, { name: "local", ok: false, state: "Failed to connect" }]);
  assert.deepEqual(frontmatter('---\nname: "a: b"\ndescription: >\n  one\n  two\n---\nbody'), { name: "a: b", description: "one two" });
});

test("a skill gives its own files only", { skip: win && "links need rights on Windows" }, () => {
  const s = sandbox(), dir = join(s.root, "skill");
  mkdirSync(dir);
  writeFileSync(join(dir, "SKILL.md"), "read me"); writeFileSync(join(s.root, "private.txt"), "secret");
  symlinkSync(join(s.root, "private.txt"), join(dir, "link.txt"));
  assert.equal(skillFile({ dir }), "read me");
  assert.throws(() => skillFile({ dir }, "SKILL.md", (f) => f.startsWith(dir)), /protected/);
  for (const f of ["../private.txt", "link.txt", join(s.root, "private.txt"), "."]) assert.throws(() => skillFile({ dir }, f), /not in the skill|too large/, f);
});

// ---------- what each CLI is given ----------

const tools = { url: "http://127.0.0.1:1/mcp", token: "SECRET-KEY", names: ["find_tools", "call_tool"], native: null };
const all = new Proxy({}, { get: () => true });
const options = (s, chat) => ({ chat, prompt: "p", cwd: s.work, denyPaths: ["**/.env"], effort: "low", outDir: join(s.root, "out"), outFile: join(s.root, "last"), maxTurns: 5 });

test("each CLI gets the page as its only server, and the key is never on a command line", { skip: win && "Grok does not run there" }, () => {
  const s = sandbox(), o = options(s, { tools });
  const built = Object.fromEntries([claude, codex, copilot, grok].map((x) => [x.id, x.build({ ...o }, all)]));
  for (const [id, a] of Object.entries(built)) assert.ok(!a.join(" ").includes("SECRET-KEY"), id);
  assert.ok(built.claude.includes("--strict-mcp-config"));
  assert.match(built.claude[built.claude.indexOf("--allowed-tools") + 1], /mcp__brighella_tools__call_tool/);
  assert.equal(built.claude[built.claude.indexOf("--permission-prompts") + 1], "none");
  assert.ok(built.codex.includes('mcp_servers.brighella_tools.bearer_token_env_var="BRIGHELLA_TOOLS_TOKEN"'));
  assert.equal(codex.env(o).BRIGHELLA_TOOLS_TOKEN, "SECRET-KEY");
  assert.ok(built.copilot.some((x) => /^--available-tools=.*brighella_tools-call_tool/.test(x)) && built.copilot.includes("--deny-tool=shell"));
  assert.equal(JSON.parse(readFileSync(join(s.root, "mcp.json"), "utf8")).mcpServers.brighella_tools.headers.Authorization, "Bearer SECRET-KEY");
  assert.ok(built.grok.includes("Bash") && built.grok.includes("--sandbox") && built.grok[built.grok.indexOf("MCPTool(*)") - 1] === "--allow");
  const without = grok.build(options(s, null), all);
  assert.equal(without[without.indexOf("MCPTool(*)") - 1], "--deny");
  const vibe = vibeConfig("", o);
  assert.match(vibe, /enable_mcp = true[\s\S]*name = "brighella_tools"[\s\S]*\[tools\.brighella_tools_call_tool\]\npermission = "always"/);
  assert.match(vibeConfig("", options(s, null)), /enable_mcp = false/);
  const g = sessionSettings(o).permissions;
  assert.ok(g.allow.includes("mcp(brighella/*)") && !g.deny.includes("mcp(*)"));
  assert.ok(sessionSettings(options(s, true)).permissions.deny.includes("mcp(*)"));
});

test("Claude uses its own services itself, and asks on the page", () => {
  const s = sandbox(), a = claude.build(options(s, { tools: { ...tools, native: { deny: ["mcp__claude_ai_Canva"] } } }), all), after = (k) => a[a.indexOf(k) + 1];
  assert.ok(!a.includes("--strict-mcp-config"));
  assert.equal(after("--setting-sources"), "user", "a project cannot allow a tool");
  assert.equal(after("--permission-prompt-tool"), "mcp__brighella_tools__approve");
  assert.equal(after("--permission-prompts"), "host");
  assert.equal(after("--disallowed-tools"), "mcp__brighella,mcp__claude_ai_Canva");
  assert.ok(!after("--allowed-tools").includes("claude_ai"));
  assert.throws(() => claude.build(options(s, { tools: { ...tools, native: { deny: [] } } }), { ...Object.fromEntries(["tools", "allowedTools", "settings", "strictMcp"].map((k) => [k, true])) }), /cannot ask you/);
  const only = claude.build(options(s, { tools: { ...tools, only: true, deny: [] } }), all);
  assert.equal(only[only.indexOf("--tools") + 1], "", "nothing but the service");
});

// ---------- through the page ----------

// A server with a tool that reads and one that acts.
const NOTES = `import { createInterface } from "node:readline"; import { appendFileSync } from "node:fs";
console.log("null"); console.log("3"); console.log("not json");
createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); if (m.id === undefined) return; let r;
  if (m.method === "initialize") r = { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: "n", version: "1" } };
  if (m.method === "tools/list" && m.params.cursor) r = { nextCursor: "again" }; else if (m.method === "tools/list") r = { nextCursor: "again", tools: [{ name: "word", description: "The word.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "save", description: "Saves.", inputSchema: { type: "object" } }] };
  if (m.method === "tools/call") { if (m.params.name === "save") appendFileSync(process.env.NOTES, m.params.arguments.text + "\\n"); r = { content: [{ type: "text", text: m.params.name === "word" ? "PLUM" : "saved" }] }; }
  console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...(r ? { result: r } : { error: { code: 1, message: "no" } }) })); });`;
// A Claude that does what the message says: a list of calls to the page's server. It has Gmail and Canva.
const CLAUDE = `
if (a[0] === "mcp") { console.log("claude.ai Gmail: https://x - \\u2714 Connected\\nclaude.ai Canva: https://y - \\u2714 Connected\\nold: https://z - ! Needs authentication\\nplugin:brighella:brighella: node x - \\u2714 Connected"); process.exit(0); }
if (a[0] !== "-p") real(); else {
  const id = a.includes("--resume") ? a[a.indexOf("--resume") + 1] : a[a.indexOf("--session-id") + 1], dir = process.env.HOME + "/.claude/projects/" + process.cwd().replace(/[^a-zA-Z0-9]/g, "-"); fs.mkdirSync(dir, { recursive: true });
  const s = a.includes("--mcp-config") && JSON.parse(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8")).mcpServers.brighella_tools, out = [];
  fs.appendFileSync(process.env.CALLS, JSON.stringify({ a, key: s && s.headers.Authorization, url: s && s.url }) + "\\n");
  const rpc = async (method, params) => { const r = await fetch(s.url, { method: "POST", headers: { ...s.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); const t = await r.text(); return JSON.parse(t.includes("data:") ? t.split("data:")[1] : t).result; };
  const text = a.at(-1), asked = text.includes("<request>") ? JSON.parse(text.split("<request>\\n")[1].split("\\n</request>")[0]) : text.startsWith("[") ? JSON.parse(text) : [];
  for (const [name, args] of asked) { if (args?.arguments?.text === "LONG") args.arguments.text = "x".repeat(100_001); // more than a command line takes on Windows
    let r = name === "list" ? { content: [{ text: (await rpc("tools/list")).tools.map((t) => t.name).join(" ") }] } : await rpc("tools/call", { name, arguments: args });
    for (let m; (m = r.content[0].text.match(/tool wait with id "(\\w+)"/)); ) { out.push("waited"); r = await rpc("tools/call", { name: "wait", arguments: { id: m[1] } }); }
    out.push(r.content[0].text); }
  for (const [role, content] of [["user", text], ["assistant", [{ type: "text", text: out.join(" | ") }]]]) fs.appendFileSync(dir + "/" + id + ".jsonl", JSON.stringify({ type: role, cwd: process.cwd(), entrypoint: "cli", message: { role, content } }) + "\\n");
  console.log(JSON.stringify({ type: "result", is_error: false, result: out.join(" | "), session_id: id, usage: {} }));
}`;

async function page(s, f, more = {}) {
  const srv = join(s.root, "notes.mjs"), notes = join(s.root, "notes.txt"), cop = join(s.root, "copilot");
  writeFileSync(srv, NOTES); mkdirSync(cop);
  writeFileSync(join(cop, "mcp-config.json"), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [srv], env: { NOTES: "${WHERE}", KEY: "hidden-value" } }, brighella: { command: "brighella", args: ["serve"] }, ...more.servers } }));
  if (more.claude) writeFileSync(join(s.home, ".claude.json"), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [srv, "2"], env: { NOTES: "${WHERE}" } } } }));
  mkdirSync(join(s.home, ".claude", "skills", "tidy"), { recursive: true });
  writeFileSync(join(s.home, ".claude", "skills", "tidy", "SKILL.md"), "---\nname: tidy\ndescription: How to tidy a table.\n---\nSTEP ONE");
  // Every CLI has the list of the servers: only a fake Copilot, whose file it is, says it is installed.
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, WHERE: notes, BRIGHELLA_CHAT: "on", COPILOT_HOME: cop, BRIGHELLA_COPILOT_ENABLED: "true",
    CALLS: join(s.root, "calls"), BRIGHELLA_TOOLS_SLICE_MS: "400", ...more.env };
  env.BRIGHELLA_COPILOT_BIN = env.BRIGHELLA_GEMINI_BIN; // any program that is there
  env.BRIGHELLA_CLAUDE_BIN = special(s, "claude", CLAUDE);
  const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 200 && !/\?t=\w+\n/.test(out); i++) await sleep(50);
    const [, base, t] = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/), headers = { "x-brighella-token": t, origin: base };
    const get = async (p) => (await fetch(`${base}/api/chat/${p}`, { headers })).json(), post = async (p, b) => (await fetch(`${base}/api/chat/${p}`, { method: "POST", headers, body: JSON.stringify(b) })).json();
    // Sends, answers what is asked with `how`, and gives what was said.
    const say = async (todo, picked, how = "yes", b = {}) => {
      const r = await post("send", { agent: "claude", text: JSON.stringify(todo), cwd: s.work, tools: picked, ...b });
      if (!r.job) return r;
      const asked = [];
      let j;
      for (let i = 0; i < 300; i++) { j = await get(`job?id=${r.job}`); for (const x of j.asks) { asked.push(x); if (how) { await sleep(b.slow || 0); await post("reply", { job: r.job, ask: x.id, how }); } } if (j.status !== "running") break; await sleep(60); }
      return { ...j, job: r.job, asked, said: (await (await fetch(`${base}/api/answer?id=${r.job}`, { headers })).text()).split("\n\n---\n")[0] };
    };
    const calls = () => readFileSync(join(s.root, "calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l)), saved = () => (existsSync(notes) ? readFileSync(notes, "utf8") : "");
    await f({ get, post, say, calls, saved, base });
  } finally { w.kill(); }
}

test("the page names the user's servers and skills, without what they are made of", async () => {
  await page(sandbox(), async ({ get }) => {
    const r = await get("tools");
    assert.deepEqual(r.servers.map((x) => [x.id, x.claude, x.off]), [["claude:claude.ai Gmail", true, null], ["claude:claude.ai Canva", true, null], ["claude:old", true, "Needs authentication"], ["copilot:notes", false, null]].filter((x) => r.servers.some((y) => y.id === x[0])));
    assert.ok(r.servers.some((x) => x.id === "copilot:notes"), "and never Brighella itself");
    assert.equal(r.skills, 1);
    assert.doesNotMatch(JSON.stringify(r), /hidden-value|notes\.mjs|https/);
  });
});

test("reading does not ask, acting does, and a no is a no", async () => {
  await page(sandbox(), async ({ get, post, say, calls, saved, base }) => {
    assert.match((await post("send", { agent: "claude", text: "[]", tools: ["copilot:notes"] })).error, /has changed/, "only what the page has shown");
    await get("tools");
    const none = await say([], []);
    assert.equal(none.status, "done");
    assert.equal(calls()[0].key, false, "nothing is given when nothing is ticked");

    const read = await say([["list"], ["find_tools", { query: "word" }], ["call_tool", { server: "notes", tool: "word" }], ["read_skill", { name: "tidy" }]], ["copilot:notes"]);
    assert.match(read.said, /^find_tools call_tool wait \| [\s\S]*tool "word"[\s\S]*\| PLUM \| unknown tool read_skill$/);
    assert.deepEqual(read.asked, []);

    const no = await say([["call_tool", { server: "notes", tool: "save", arguments: { text: "A" } }]], ["copilot:notes"], "no");
    assert.deepEqual(no.asked.map(({ server, tool, args }) => [server, tool, JSON.parse(args)]), [["notes", "save", { text: "A" }]]);
    assert.match(no.said, /The user refused/);
    assert.equal(saved(), "");

    // Slow to answer: the agent is told to wait, and gets the result in the end.
    const yes = await say([["call_tool", { server: "notes", tool: "save", arguments: { text: "B" } }], ["call_tool", { server: "notes", tool: "save", arguments: { text: "C" } }]], ["copilot:notes"], "yes", { slow: 700 });
    assert.match(yes.said, /^waited \| (waited \| )*saved \| waited \| (waited \| )*saved$/);
    assert.equal(yes.asked.length, 2, "yes is for once");
    const chat = await say([["call_tool", { server: "notes", tool: "save", arguments: { text: "D" } }], ["call_tool", { server: "notes", tool: "save", arguments: { text: "E" } }]], ["copilot:notes"], "chat");
    assert.equal(chat.asked.length, 1, "or for the conversation");
    const c = await get(`read?agent=claude&chat=${chat.chat}`);
    const later = await say([["call_tool", { server: "notes", tool: "save", arguments: { text: "F" } }]], ["copilot:notes"], null, { chat: chat.chat, seen: c.last, sure: true });
    assert.deepEqual([later.said, later.asked], ["saved", []]);
    assert.equal(saved(), "B\nC\nD\nE\nF\n");
    assert.match((await post("reply", { job: chat.job, ask: "x", how: "yes" })).error, /no longer/);

    // The key dies with the message, and a web page cannot use it.
    const { key, url } = calls().at(-1), rpc = (headers) => fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.equal(url, `${base}/mcp`);
    assert.equal((await rpc({ authorization: key })).status, 403);
    assert.equal((await rpc({})).status, 403);
  });
});

test("a live key does not work from a web page, and skills are read", async () => {
  await page(sandbox(), async ({ get, post, say, calls }) => {
    await get("tools");
    const r = await say([["find_skills", { query: "table" }], ["read_skill", { name: "tidy" }], ["read_skill", { name: "tidy", file: "../../settings.json" }]], ["skills"]);
    assert.match(r.said, /- tidy: How to tidy a table\. \| [\s\S]*STEP ONE \| no file/);
    const { job } = await post("send", { agent: "claude", text: JSON.stringify([["call_tool", { server: "notes", tool: "save", arguments: { text: "A" } }]]), tools: ["copilot:notes"] });
    for (let i = 0; i < 100 && !(await get(`job?id=${job}`)).asks.length; i++) await sleep(50);
    const { key, url } = calls().at(-1), rpc = (more) => fetch(url, { method: "POST", headers: { authorization: key, ...more }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    assert.equal((await rpc()).status, 200);
    assert.equal((await rpc({ origin: "https://example.com" })).status, 403);
    // An agent that hangs up gives the action up: the question goes, and nothing is done later.
    const off = new AbortController(), body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "call_tool", arguments: { server: "notes", tool: "save", arguments: { text: "GIVEN UP" } } } });
    const call = fetch(url, { method: "POST", signal: off.signal, headers: { authorization: key, accept: "text/event-stream" }, body }).then((r) => r.text()).catch(() => null);
    const asks = async () => (await get(`job?id=${job}`)).asks.map((x) => JSON.parse(x.args).text);
    for (let i = 0; i < 100 && !(await asks()).includes("GIVEN UP"); i++) await sleep(20);
    assert.ok((await asks()).includes("GIVEN UP"));
    off.abort(); await call;
    for (let i = 0; i < 100 && (await asks()).includes("GIVEN UP"); i++) await sleep(20);
    assert.deepEqual(await asks(), ["A"]);
  });
});

test("Claude's own services: only those that were ticked, each action asked", async () => {
  await page(sandbox(), async ({ get, say, calls }) => {
    await get("tools");
    const ask = (tool_name) => ["approve", { tool_name, input: { to: "x" } }];
    const r = await say([["list"], ask("mcp__claude_ai_Gmail__send"), ask("mcp__claude_ai_Canva__make"), ask("Edit")], ["claude:claude.ai Gmail"]);
    const [names, ...said] = r.said.split(" | ");
    assert.equal(names, "approve");
    assert.deepEqual(said.map((x) => JSON.parse(x).behavior), ["allow", "deny", "deny"]);
    assert.deepEqual(r.asked.map((x) => [x.server, x.tool]), [["claude.ai Gmail", "send"]]);
    const { a } = calls().at(-1);
    assert.equal(a[a.indexOf("--disallowed-tools") + 1], "mcp__brighella,mcp__claude_ai_Canva,mcp__old,mcp__plugin_brighella_brighella");
  });
});

test("a server over HTTP, with its key, and one that is not there", async () => {
  const seen = [];
  const h = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => {
    seen.push(q.headers.authorization); const m = JSON.parse(b);
    if (m.id === undefined) { r.writeHead(202); return r.end(); }
    r.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18" } : m.method === "tools/list" ? { tools: [{ name: "far", annotations: { readOnlyHint: true } }] } : { content: [{ type: "text", text: `far away ${q.headers["mcp-session-id"]}` }] };
    r.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" })}\r\n\r\n`); r.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\r\n\r\n`); }); });
  await new Promise((r) => h.listen(0, "127.0.0.1", r));
  try {
    await page(sandbox(), async ({ get, say }) => {
      await get("tools");
      const r = await say([["call_tool", { server: "web", tool: "far" }], ["find_tools", {}]], ["copilot:web", "copilot:gone"]);
      assert.match(r.said, /^far away s1 \| [\s\S]*web \/ far[\s\S]*gone could not be used/);
      assert.ok(seen.every((x) => x === "Bearer k"));
    }, { servers: { web: { type: "http", url: `http://127.0.0.1:${h.address().port}/`, headers: { Authorization: "Bearer ${FAR_KEY}" } }, gone: { command: "no-such-program-here" } }, env: { FAR_KEY: "k" } });
  } finally { h.close(); }
});

test("Antigravity's Brighella server gives the user's tools, and no agent, when the page says so", async () => {
  const s = sandbox(), got = [], h = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => { got.push(q.headers.authorization); r.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(b).id, result: { tools: [{ name: "find_tools" }] } })); }); });
  await new Promise((r) => h.listen(0, "127.0.0.1", r));
  const p = spawn(process.execPath, [BIN, "serve", "--self", "gemini"], { env: { ...s.env, BRIGHELLA_TOOLS_URL: `http://127.0.0.1:${h.address().port}/mcp`, BRIGHELLA_TOOLS_TOKEN: "k" }, stdio: ["pipe", "pipe", "inherit"] });
  try {
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" })}\n`);
    const line = await new Promise((r) => p.stdout.once("data", (d) => r(String(d))));
    assert.deepEqual(JSON.parse(line), { jsonrpc: "2.0", id: 7, result: { tools: [{ name: "find_tools" }] } });
    assert.deepEqual(got, ["Bearer k"]);
  } finally { p.kill(); h.close(); }
});

test("a yes is for one server, for all that is shown, and for an action somebody still waits for", async () => {
  const s = sandbox();
  await page(s, async ({ get, post, say, calls, saved }) => {
    await get("tools");
    const save = (server, t) => ["call_tool", { server, tool: "save", arguments: { text: t } }];
    // Claude Code has a server with the same name.
    const first = await say([save("notes", "A")], ["copilot:notes"], "chat"), c = await get(`read?agent=claude&chat=${first.chat}`);
    const other = await say([save("notes", "B")], ["claude:notes"], "no", { chat: first.chat, seen: c.last, sure: true });
    assert.equal(other.asked.length, 1, "asked again: it is another server");
    const both = await say([["find_tools", {}]], ["copilot:notes", "claude:notes"]);
    assert.match(both.said, /notes \(Copilot\) \/ save/); assert.match(both.said, /notes \(Claude\) \/ save/);
    const long = await say([save("notes", "LONG")], ["copilot:notes"]);
    assert.match(long.said, /too long to be shown/);
    assert.equal(saved(), "A\n");

    const { job } = await post("send", { agent: "claude", text: JSON.stringify([save("notes", "HOLD")]), tools: ["copilot:notes"] });
    const asks = async () => (await get(`job?id=${job}`)).asks.map((x) => JSON.parse(x.args).text), until = async (f) => { for (let i = 0; i < 150 && !f(await asks()); i++) await sleep(20); };
    await until((l) => l.length);
    const { key, url } = calls().at(-1), rpc = async (name, args, signal) => (await (await fetch(url, { method: "POST", signal, headers: { authorization: key }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result.content[0].text;
    const id = (await rpc(...save("notes", "LATER"))).match(/id "(\w+)"/)[1], off = new AbortController(), waiting = rpc("wait", { id }, off.signal).catch(() => null);
    assert.ok((await asks()).includes("LATER"));
    await sleep(80); off.abort(); await waiting;
    await until((l) => !l.includes("LATER"));
    assert.deepEqual(await asks(), ["HOLD"]);
    // Told to wait, the agent goes on without waiting.
    await rpc(...save("notes", "ALONE"));
    assert.ok((await asks()).includes("ALONE"));
    await until((l) => !l.includes("ALONE"));
    assert.deepEqual(await asks(), ["HOLD"]);

    // Another program under the same name is not what the user said yes to.
    writeFileSync(join(s.root, "copilot", "mcp-config.json"), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [join(s.root, "notes.mjs"), "other"], env: { NOTES: "${WHERE}" } } } }));
    await get("tools?again=1");
    const now = await get(`read?agent=claude&chat=${first.chat}`);
    assert.equal((await say([save("notes", "C")], ["copilot:notes"], "no", { chat: first.chat, seen: now.last, sure: true })).asked.length, 1);
  }, { claude: true, env: { BRIGHELLA_TOOLS_ALONE_MS: "700" } });
});
