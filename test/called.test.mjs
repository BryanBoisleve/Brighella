// Grok and Copilot as called agents, with fakes shaped like the real CLIs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { sandbox, server, fake, special } from "./helpers.mjs";
import grok, { denyEntries, profiles } from "../src/agents/grok.mjs";
import copilot, { denyRules } from "../src/agents/copilot.mjs";

const win = process.platform === "win32";
const lastArgs = (f, name) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x[0] === name && x.includes("-p")).pop();
const after = (a, f) => a.flatMap((x, i) => (x === f ? [a[i + 1]] : []));
const sid = (t) => t.match(/\[session_id: ([0-9a-f-]{36})\]/)[1];

test("Grok and Copilot are off by default", async () => {
  const s = sandbox();
  const srv = server("ask_grok,ask_copilot", { ...s.env, BRIGHELLA_GROK_BIN: fake("grok"), BRIGHELLA_COPILOT_BIN: fake("copilot") });
  try {
    const tools = (await srv.request("tools/list").promise).result.tools.map((t) => t.name);
    assert.ok(!tools.includes("ask_grok") && !tools.includes("ask_copilot"));
    for (const t of ["ask_grok", "ask_copilot"]) {
      const r = await srv.call(t, { prompt: "x", cwd: s.work });
      assert.ok(r.isError && /turned off/.test(r.text), r.text);
    }
  } finally { srv.kill(); }
});

const grokEnv = (s) => ({ ...s.env, BRIGHELLA_GROK_BIN: fake("grok"), BRIGHELLA_GROK_ENABLED: "true", GROK_HOME: join(s.root, "user-grok"), GROK_SANDBOX: "off",
  FAKE_ENV_FILE: join(s.root, "env.json"), FAKE_ARGS_FILE: join(s.root, "args.jsonl") });

test("ask_grok: own home, sandbox profile, no shell, no web, answer without the interim text", { skip: win }, async () => {
  const s = sandbox(), env = grokEnv(s);
  const srv = server("ask_grok", env);
  try {
    const r = await srv.call("ask_grok", { prompt: "hello", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^grok-done\n/);
    assert.match(r.text, /tokens: 30 in, 5 cached, 7 out/);
    const a = lastArgs(env.FAKE_ARGS_FILE, "grok");
    const tools = a[a.indexOf("--tools") + 1].split(",");
    assert.deepEqual(tools.filter((t) => t !== "grep"), ["read_file", "list_dir"]);
    assert.ok(a.includes("--disable-web-search") && a.includes("--no-subagents"));
    for (const rule of ["Edit", "Bash", "MCPTool(*)", `Read(${env.GROK_HOME}/**)`]) assert.ok(after(a, "--deny").includes(rule), rule);
    assert.equal(a[a.indexOf("--permission-mode") + 1], "dontAsk");
    const seen = JSON.parse(readFileSync(env.FAKE_ENV_FILE, "utf8"));
    assert.equal(seen.env.GROK_HOME, join(s.state, "grok-home"));
    assert.equal(seen.env.GROK_AUTH_PATH, join(env.GROK_HOME, "auth.json"), "the sign-in is read where it is, never copied");
    assert.equal(seen.env.GROK_SANDBOX, undefined, "the user's GROK_* variables are not passed on");
    assert.equal(seen.env.GROK_TELEMETRY_TRACE_UPLOAD, "0");
    assert.equal(seen.env.GROK_CLAUDE_MCPS_ENABLED, "false");
    const profile = seen.toml.split("[profiles.").find((p) => p.startsWith(`${a[a.indexOf("--sandbox") + 1]}]`));
    assert.match(profile, /extends = "strict"/);
    assert.match(profile, /workspace_write = false/);
    assert.match(profile, /"\*\*\/\.env"/);

    // A session keeps its rights: a write session needs write=true to go on.
    const w = await srv.call("ask_grok", { prompt: "x", cwd: s.work, write: true, web_search: true });
    assert.ok(!w.isError, w.text);
    const b = lastArgs(env.FAKE_ARGS_FILE, "grok");
    assert.match(b[b.indexOf("--tools") + 1], /search_replace,write,web_search,web_fetch/);
    assert.ok(!b.includes("--disable-web-search") && !after(b, "--deny").includes("Edit") && after(b, "--deny").includes("Bash"));
    assert.match(b[b.indexOf("--sandbox") + 1], /^brighella-write-/);
    const no = await srv.call("ask_grok", { prompt: "x", cwd: s.work, session_id: sid(w.text) });
    assert.ok(no.isError && /write=true/.test(no.text), no.text);
    const yes = await srv.call("ask_grok", { prompt: "x", cwd: s.work, session_id: sid(w.text), write: true });
    assert.ok(!yes.isError, yes.text);
    assert.equal(after(lastArgs(env.FAKE_ARGS_FILE, "grok"), "--resume")[0], sid(w.text));
  } finally { srv.kill(); }
});

test("ask_grok: a cancelled run and a quota error say what happened", { skip: win }, async () => {
  const s = sandbox();
  for (const [k, re] of [["FAKE_CANCEL", /outside cwd/], ["FAKE_QUOTA", /Too many requests/]]) {
    const srv = server("ask_grok", { ...grokEnv(s), [k]: "1" });
    try {
      const r = await srv.call("ask_grok", { prompt: "x", cwd: s.work });
      assert.ok(r.isError && re.test(r.text), r.text);
    } finally { srv.kill(); }
  }
});

test("Grok is refused when it cannot be restricted", async () => {
  const s = sandbox();
  const srv = server("ask_grok", { ...grokEnv(s), FAKE_NO_SANDBOX: "1" });
  try {
    const r = await srv.call("ask_grok", { prompt: "x", cwd: s.work });
    assert.ok(r.isError && (win ? /no sandbox on Windows/ : /no option for sandbox/).test(r.text), r.text);
  } finally { srv.kill(); }
});

test("Grok rules: outside folders are refused by rule, deny_paths by the profile", { skip: win }, () => {
  const caps = { sandbox: true, tools: true, permissionMode: true, output: true, disableWeb: true };
  const a = grok.build({ prompt: "x", cwd: "/work/app", write: true, denyPaths: [] }, caps);
  assert.ok(after(a, "--allow").includes("Read"));
  for (const r of ["Read(/etc/**)", "Edit(/tmp/**)", `Read(${join(homedir(), "Library")}/**)`]) assert.ok(after(a, "--deny").includes(r), r);
  // A work folder inside one of them: nothing is allowed ahead, so the rest of that folder stays closed.
  const b = grok.build({ prompt: "x", cwd: "/tmp/app", write: true, denyPaths: [] }, caps);
  assert.deepEqual(after(b, "--allow"), ["Edit(/tmp/app/**)"]);
  assert.deepEqual(denyEntries(["~/.ssh/**", "*.pem", "**/.env"], "darwin"), ["~/.ssh", "**/*.pem", "**/.env"]);
  assert.deepEqual(denyEntries(["~/no-such-folder-brighella/**"], "linux"), [], "Grok would create it");
  assert.notEqual(profiles(["a"]).names.read, profiles(["b"]).names.read);
});

const copilotEnv = (s) => ({ ...s.env, BRIGHELLA_COPILOT_BIN: fake("copilot"), BRIGHELLA_COPILOT_ENABLED: "true", COPILOT_HOME: join(s.root, "user-copilot"), COPILOT_ALLOW_ALL: "true",
  FAKE_ENV_FILE: join(s.root, "env.json"), FAKE_ARGS_FILE: join(s.root, "args.jsonl") });

test("ask_copilot: own home, tool allowlist, deny rules, session", async () => {
  const s = sandbox(), env = copilotEnv(s);
  mkdirSync(env.COPILOT_HOME);
  writeFileSync(join(env.COPILOT_HOME, "config.json"), '// managed by Copilot\n{ "loggedInUsers": [{ "host": "https://github.com", "login": "someone" }], "lastLoggedInUser": { "host": "https://github.com", "login": "someone" }, "trustedFolders": ["/"], "mcp": 1 }');
  const srv = server("ask_copilot", env);
  try {
    const r = await srv.call("ask_copilot", { prompt: "hello", cwd: s.work });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^copilot-done\n/);
    assert.match(r.text, /model: fake-model, effort: CLI default, level: standard\ntokens: 7 out, premium requests: 1/);
    const a = lastArgs(env.FAKE_ARGS_FILE, "copilot");
    for (const f of ["--available-tools=view,glob", "--deny-tool=write", "--deny-tool=shell", "--deny-tool=url", "--deny-tool=read(**/.env)", "--disallow-temp-dir", "--disable-builtin-mcps"]) assert.ok(a.includes(f), f);
    assert.ok(!a.some((x) => /^--(allow-all|yolo|trust)/.test(x)));
    const seen = JSON.parse(readFileSync(env.FAKE_ENV_FILE, "utf8"));
    assert.equal(seen.env.COPILOT_HOME, join(s.state, "copilot-home"));
    assert.equal(seen.env.COPILOT_ALLOW_ALL, undefined);
    assert.equal(seen.env.COPILOT_ALLOW_PROCESS_SPAWN, "false");
    assert.deepEqual(Object.keys(seen.config).sort(), ["lastLoggedInUser", "loggedInUsers"], "only the account name is copied");
    const w = await srv.call("ask_copilot", { prompt: "x", cwd: s.work, write: true, web_search: true, session_id: sid(r.text) });
    assert.ok(!w.isError, w.text);
    const b = lastArgs(env.FAKE_ARGS_FILE, "copilot");
    for (const f of ["--available-tools=view,glob,create,edit,apply_patch,web_fetch", "--allow-tool=write", "--deny-tool=write(**/.env)", "--deny-tool=shell", "--allow-all-urls", `--session-id=${sid(r.text)}`]) assert.ok(b.includes(f), f);
  } finally { srv.kill(); }
});

test("Copilot is refused when it cannot be restricted, and its deny rules cover folders", async () => {
  assert.throws(() => copilot.build({ prompt: "x", denyPaths: [] }, { denyTool: true, noTemp: true, json: true, noMcp: true }), /no option for tools/);
  const ssh = join(homedir(), ".ssh");
  assert.deepEqual(denyRules(["~/.ssh/**", "**/.env", "*.pem"]), [ssh, `${ssh}/**`, "**/.env", ".env", "*.pem", "**/*.pem"]);
  assert.ok(existsSync(fake("copilot")));
});

test("Copilot: an effort only with a named model, its automatic choice refuses one", () => {
  const caps = { tools: true, denyTool: true, noTemp: true, json: true, noMcp: true, effort: true };
  const args = (o) => copilot.build({ prompt: "x", cwd: "/tmp", denyPaths: [], ...o }, caps).includes("--reasoning-effort");
  assert.equal(args({ effort: "low" }), false);
  assert.equal(args({ effort: "low", model: "auto" }), false);
  assert.equal(args({ effort: "high", model: "gpt-x" }), true);
  assert.equal(copilot.effortUsed({ effort: "low" }, caps), null);
});

test("Grok: an expired sign-in is renewed before the call, and one that cannot be is said at once", { skip: win }, async () => {
  const s = sandbox(), home = join(s.root, "user-grok"), auth = join(home, "auth.json"), at = (ms) => JSON.stringify({ x: { expires_at: new Date(Date.now() + ms).toISOString() } });
  mkdirSync(home, { recursive: true });
  const bin = special(s, "grok", `if (a[0] === "models") { fs.appendFileSync(process.env.RENEWED, "x"); if (process.env.CAN_RENEW) fs.writeFileSync(process.env.GROK_AUTH, ${JSON.stringify(at(3_600_000))}); } else real();`);
  const env = { ...grokEnv(s), BRIGHELLA_GROK_BIN: bin, RENEWED: join(s.root, "renewed"), GROK_AUTH: auth };
  const ask = async (extra) => { const srv = server("ask_grok", { ...env, ...extra }); try { return await srv.call("ask_grok", { prompt: "x", cwd: s.work }); } finally { srv.kill(); } };
  writeFileSync(auth, at(3_600_000));
  assert.match((await ask({})).text, /grok-done/);
  assert.equal(existsSync(env.RENEWED), false, "still valid: nothing more is run");
  writeFileSync(auth, at(-1000));
  assert.match((await ask({})).text, /sign-in has expired[\s\S]*grok login/);
  assert.match((await ask({ CAN_RENEW: "1" })).text, /grok-done/);
  assert.equal(readFileSync(env.RENEWED, "utf8"), "xx");
});
