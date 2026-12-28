// setup / uninstall in a temporary HOME, with fake CLIs. Real config files are never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, cli, BIN, server, sleep } from "./helpers.mjs";

function home() {
  const s = sandbox();
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, CODEX_HOME: join(s.home, ".codex"), FAKE_ARGS_FILE: join(s.root, "args.jsonl") };
  mkdirSync(join(s.home, ".claude"), { recursive: true });
  mkdirSync(join(s.home, ".codex"), { recursive: true });
  const settings = `{\n  "model": "opus",\n  "env": {\n    "FOO": "1"\n  }\n}\n`;
  const toml = `model = "gpt"\n\n[mcp_servers.other]\ncommand = "x"\n`;
  writeFileSync(join(s.home, ".claude", "settings.json"), settings);
  writeFileSync(join(s.home, ".codex", "config.toml"), toml);
  // As after a fresh Antigravity install: an empty mcp_config.json, and user settings.
  mkdirSync(join(s.home, ".gemini", "config"), { recursive: true });
  mkdirSync(join(s.home, ".gemini", "antigravity-cli"), { recursive: true });
  const agyMcp = join(s.home, ".gemini", "config", "mcp_config.json"), agySettings = join(s.home, ".gemini", "antigravity-cli", "settings.json");
  const agySettingsText = `{\n  "agentMode": "auto"\n}\n`;
  writeFileSync(agyMcp, "");
  writeFileSync(agySettings, agySettingsText);
  return { s, env, settings, toml, agyMcp, agySettings, agySettingsText, settingsFile: join(s.home, ".claude", "settings.json"), tomlFile: join(s.home, ".codex", "config.toml") };
}

test("dry run changes nothing", () => {
  const h = home();
  const r = cli(h.env, "setup", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dry run/);
  assert.equal(readFileSync(h.settingsFile, "utf8"), h.settings);
  assert.equal(readFileSync(h.tomlFile, "utf8"), h.toml);
  assert.ok(!existsSync(join(h.s.config, "config.json")));
});

test("setup registers both sides, uninstall restores the files exactly", () => {
  const h = home();
  const r = cli(h.env, "setup", "--hook");
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const calls = readFileSync(join(h.s.root, "args.jsonl"), "utf8");
  assert.match(calls, /"mcp","add-json","-s","user","brighella"/);
  const settings = JSON.parse(readFileSync(h.settingsFile, "utf8"));
  assert.equal(settings.env.MCP_TOOL_TIMEOUT, "660000");
  assert.equal(settings.env.FOO, "1");
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /brighella\.mjs['"]? hook$/);
  const toml = readFileSync(h.tomlFile, "utf8");
  assert.ok(toml.startsWith(h.toml.trimEnd()), "existing Codex config kept");
  assert.match(toml, /\[mcp_servers\.brighella\]\ncommand = ".+"\nargs = \[.*"--self", "codex"\]/);
  assert.match(toml, /\[mcp_servers\.brighella\.tools\.ask_gemini\]\napproval_mode = "approve"/);
  assert.match(calls, /\\"--self\\",\\"claude\\"/, "Claude Code starts serve --self claude");
  const agyMcp = JSON.parse(readFileSync(join(h.s.home, ".gemini", "config", "mcp_config.json"), "utf8")).mcpServers.brighella;
  assert.deepEqual(agyMcp.args.slice(-2), ["--self", "gemini"], "Antigravity starts serve --self gemini");
  assert.equal(agyMcp.timeoutSeconds, 660);
  assert.deepEqual(JSON.parse(readFileSync(join(h.s.home, ".gemini", "antigravity-cli", "settings.json"), "utf8")).permissions.allow, ["mcp(brighella/*)"]);
  assert.match(toml, /tool_timeout_sec = 660/);
  assert.match(toml, /\[mcp_servers\.brighella\.tools\.ask_claude\]\napproval_mode = "approve"/);
  assert.ok(existsSync(`${h.settingsFile}.bak-brighella`) && existsSync(`${h.tomlFile}.bak-brighella`));
  const codexHooks = JSON.parse(readFileSync(join(h.s.home, ".codex", "hooks.json"), "utf8"));
  assert.equal(codexHooks.hooks.PreToolUse[0].matcher, "^apply_patch$");
  assert.match(codexHooks.hooks.PreToolUse[0].hooks[0].command, / hook$/);
  const agyHooks = JSON.parse(readFileSync(join(h.s.home, ".gemini", "config", "hooks.json"), "utf8"));
  assert.equal(agyHooks["brighella-lock"].PreToolUse[0].matcher, "^(write_file|edit_file)$");
  assert.match(cli(h.env, "config", "get", "claude_bin").stdout, /fakes[\\/]+claude/);

  // setup twice is idempotent
  assert.equal(cli(h.env, "setup").status, 0);
  assert.equal((readFileSync(h.tomlFile, "utf8").match(/\[mcp_servers\.brighella\]/g) || []).length, 1);
  assert.equal(JSON.parse(readFileSync(h.settingsFile, "utf8")).hooks.PreToolUse.length, 1, "hook kept, not duplicated");

  const u = cli(h.env, "uninstall");
  assert.equal(u.status, 0, u.stderr);
  assert.equal(readFileSync(h.settingsFile, "utf8"), h.settings, "settings.json identical to before");
  assert.equal(readFileSync(h.tomlFile, "utf8"), h.toml, "config.toml identical to before");
  assert.equal(readFileSync(h.agyMcp, "utf8"), "", "mcp_config.json back to its empty state");
  assert.equal(readFileSync(h.agySettings, "utf8"), h.agySettingsText, "Antigravity settings.json identical to before");
  assert.ok(!existsSync(join(h.s.home, ".codex", "hooks.json")) && !existsSync(join(h.s.home, ".gemini", "config", "hooks.json")), "hook files created by setup are removed");
  assert.match(readFileSync(join(h.s.root, "args.jsonl"), "utf8"), /"mcp","remove","-s","user","brighella"/);
});

test("run through npx: setup copies the package to a stable folder, uninstall removes it", () => {
  const h = home();
  const data = join(h.s.root, "data");
  const env = { ...h.env, BRIGHELLA_FORCE_COPY: "1", BRIGHELLA_DATA_DIR: data };
  assert.equal(cli(env, "setup").status, 0);
  const version = JSON.parse(readFileSync(join(BIN, "..", "..", "package.json"), "utf8")).version;
  const copy = join(data, version, "bin", "brighella.mjs");
  assert.ok(existsSync(copy) && existsSync(join(data, version, "src", "server.mjs")));
  assert.ok(readFileSync(h.tomlFile, "utf8").includes(JSON.stringify(copy)), "Codex starts the copy");
  const addJson = readFileSync(join(h.s.root, "args.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((a) => a[1] === "add-json");
  assert.equal(JSON.parse(addJson[5]).args[0], copy, "Claude Code starts the copy");
  const r = spawnSync(process.execPath, [copy, "--version"], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), version, "the copy runs on its own");
  assert.equal(cli(env, "uninstall").status, 0);
  assert.ok(!existsSync(data), "uninstall removes the copy");
});

test("--only codex leaves Claude Code alone, --no-hook removes the hook", () => {
  const h = home();
  cli(h.env, "setup", "--hook");
  assert.equal(cli(h.env, "setup", "--no-hook").status, 0);
  assert.equal(JSON.parse(readFileSync(h.settingsFile, "utf8")).hooks, undefined);
  cli(h.env, "uninstall");
  const h2 = home();
  assert.equal(cli(h2.env, "setup", "--only", "codex").status, 0);
  assert.equal(readFileSync(h2.settingsFile, "utf8"), h2.settings);
  assert.match(readFileSync(h2.tomlFile, "utf8"), /mcp_servers\.brighella/);
});

test("hook blocks the master's edits in a folder an agent is writing in", async () => {
  const h = home();
  const srv = server("ask_codex", { ...h.env, FAKE_MS: "3000" });
  const runHook = (file, extraEnv = {}) => spawnSync(process.execPath, [BIN, "hook"], {
    input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: file }, cwd: h.s.work }),
    env: { ...h.env, ...extraEnv }, encoding: "utf8",
  });
  try {
    assert.equal(runHook(join(h.s.work, "a.txt")).status, 0, "no lock: allowed");
    const call = srv.call("ask_codex", { prompt: "x", cwd: h.s.work, write: true });
    for (let i = 0; i < 60; i++) { if (existsSync(join(h.s.state, "locks")) && runHook(join(h.s.work, "a.txt")).status === 2) break; await sleep(50); }
    const r = runHook(join(h.s.work, "new", "deep.txt"));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Codex is writing in/);
    assert.equal(runHook(join(h.s.root, "elsewhere.txt")).status, 0, "other folders are free");
    const lock = JSON.parse(readFileSync(join(h.s.state, "locks", readdirSync(join(h.s.state, "locks")).find((f) => f.endsWith(".lock"))), "utf8"));
    assert.equal(runHook(join(h.s.work, "a.txt"), { BRIGHELLA_JOB: lock.job }).status, 0, "the agent holding the lock may edit");
    // Codex master: apply_patch payload, blocked with exit code 2.
    const codexPayload = { tool_name: "apply_patch", cwd: h.s.work, tool_input: { command: "*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n*** End Patch\n" } };
    const c = spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify(codexPayload), env: h.env, encoding: "utf8" });
    assert.equal(c.status, 2, c.stderr);
    assert.match(c.stderr, /cannot be edited now/);
    // Antigravity master: toolCall payload, blocked with exit 0 and a deny decision.
    const agyPayload = { cwd: h.s.work, toolCall: { name: "edit_file", args: { Path: join(h.s.work, "a.txt") } } };
    const g = spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify(agyPayload), env: h.env, encoding: "utf8" });
    assert.equal(g.status, 0);
    assert.equal(JSON.parse(g.stdout).decision, "deny");
    const free = spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify({ ...agyPayload, toolCall: { name: "edit_file", args: { Path: join(h.s.root, "x.txt") } } }), env: h.env, encoding: "utf8" });
    assert.equal(free.stdout.trim(), "", "other folders: no decision, the edit goes through");
    await call;
    assert.equal(runHook(join(h.s.work, "a.txt")).status, 0, "lock released: allowed");
  } finally { srv.kill(); }
});

test("setup ends with the steps left to the user, doctor checks that Codex trusts the hook", () => {
  const h = home();
  const on = cli(h.env, "setup", "--hook");
  assert.equal(on.status, 0, on.stderr);
  const last = on.stdout.split("What is left for you to do:")[1];
  assert.match(last, /1\. Quit and reopen every Claude Code, Codex, Antigravity \(Gemini\) window/);
  assert.match(last, /2\. In the reopened Codex, type \/hooks.*trust "Brighella folder lock"/);
  assert.match(last, /3\. Check: .*brighella\.mjs['"]? doctor/);
  assert.match(last, /AI agent/);

  const doc = (trust) => cli({ ...h.env, ...(trust ? { FAKE_HOOK_TRUST: trust } : {}) }, "doctor").stdout;
  assert.match(doc("trusted"), /ok {4}Codex: lock hook installed and trusted[\s\S]*All good\.\s*$/);
  const not = doc("untrusted");
  assert.match(not, /warn {2}Codex: lock hook installed but not active \(untrusted\)/);
  assert.match(not, /Left for you to do:\n {2}- Reopen Codex, type \/hooks/);
  assert.doesNotMatch(not, /All good/);
  assert.match(doc("missing"), /lock hook not seen by Codex/);
  assert.match(doc(), /did not say whether it is trusted/, "an older Codex: no false alarm");

  const off = cli(h.env, "setup", "--no-hook");
  assert.doesNotMatch(off.stdout.split("What is left for you to do:")[1], /\/hooks/, "no hook: nothing to trust");
  assert.doesNotMatch(doc("untrusted"), /lock hook/);
});

test("setup and uninstall keep everything the user added to config.toml after our tables", async () => {
  const { removeCodexTables } = await import("../src/setup.mjs");
  const ours = '[mcp_servers.brighella]\ncommand = "x"\n\n[mcp_servers.brighella.tools.ask_all] # ours\napproval_mode = "approve"\n\n';
  const theirs = '[[skills.config]]\nname = "mine"\n\n[profiles.work] # note\nmodel = "y"\n\n[hooks.state."/a/b]c:pre_tool_use:0:0"]\nenabled = true\n\n[mcp_servers.brighella2]\ncommand = "z"\n';
  assert.equal(removeCodexTables(ours + theirs), theirs);
});

test("a file that cannot be edited stops setup before anything changes; uninstall does the rest", () => {
  const h = home();
  const hooks = join(h.s.home, ".codex", "hooks.json");
  writeFileSync(hooks, "{ // comment\n}");
  const r = cli(h.env, "setup", "--hook");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /Nothing was changed[\s\S]*hooks\.json/);
  assert.equal(readFileSync(h.tomlFile, "utf8"), h.toml);
  assert.equal(readFileSync(h.settingsFile, "utf8"), h.settings);
  writeFileSync(hooks, "\uFEFF{}"); // as PowerShell writes it
  assert.equal(cli(h.env, "setup", "--hook").status, 0);
  writeFileSync(h.settingsFile, "{ broken");
  const u = cli(h.env, "uninstall");
  assert.equal(u.status, 0, u.stderr);
  assert.match(u.stdout, /could not be edited/);
  assert.equal(readFileSync(h.tomlFile, "utf8"), h.toml, "Codex cleaned all the same");
  assert.equal(readFileSync(h.agySettings, "utf8"), h.agySettingsText, "Antigravity too");
});

test("uninstall keeps files the user edited since, and works without its record", () => {
  const h = home();
  const hooks = join(h.s.home, ".codex", "hooks.json");
  cli(h.env, "setup", "--hook");
  writeFileSync(hooks, JSON.stringify({ ...JSON.parse(readFileSync(hooks, "utf8")), notes: {} }));
  spawnSync(process.execPath, ["-e", "require('fs').rmSync(process.argv[1])", join(h.s.config, "install.json")]);
  const u = cli(h.env, "uninstall");
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(JSON.parse(readFileSync(hooks, "utf8")), { notes: {} });
  for (const f of [h.agyMcp, h.agySettings, h.tomlFile, h.settingsFile]) assert.doesNotMatch(readFileSync(f, "utf8"), /brighella/, f);
});

test("--only and --no-hook leave the other CLIs' hooks alone, --name=value works", () => {
  const h = home();
  const hooks = join(h.s.home, ".codex", "hooks.json");
  cli(h.env, "setup", "--hook");
  assert.equal(cli(h.env, "setup", "--only=claude", "--no-hook").status, 0);
  assert.doesNotMatch(readFileSync(h.settingsFile, "utf8"), /brighella/);
  assert.equal(cli(h.env, "setup").status, 0);
  assert.match(readFileSync(hooks, "utf8"), /brighella/, "Codex keeps its hook");
  assert.doesNotMatch(readFileSync(h.settingsFile, "utf8"), /brighella/, "Claude Code stays without");
  cli(h.env, "setup", "--profile=careful");
  assert.equal(cli(h.env, "config", "get", "allow_write").stdout.trim(), "false");
  assert.match(cli(h.env, "setup", "--profile").stderr, /--profile expects a value/);
});

test("the servers get git, the user's PATH and the folders the user moved", () => {
  const h = home();
  const extra = join(h.s.root, "tools");
  mkdirSync(extra);
  cli({ ...h.env, PATH: `${extra}${process.platform === "win32" ? ";" : ":"}${h.env.PATH}` }, "setup");
  const env = JSON.parse(readFileSync(h.agyMcp, "utf8")).mcpServers.brighella.env;
  assert.ok(env.PATH.includes(extra));
  assert.equal(env.CODEX_HOME, h.env.CODEX_HOME);
  assert.equal(env.BRIGHELLA_CONFIG_DIR, h.s.config);
});
