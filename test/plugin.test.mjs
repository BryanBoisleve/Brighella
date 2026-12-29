// The Claude Code plugin: its files match the code, and setup does not register things twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, cli } from "./helpers.mjs";
import { COMMANDS, commandText } from "../src/commands.mjs";

const root = join(import.meta.dirname, ".."), json = (f) => JSON.parse(readFileSync(join(root, f), "utf8"));

test("plugin files: same version and same commands as the code", () => {
  assert.equal(json(".claude-plugin/plugin.json").version, json("package.json").version, "run node scripts/plugin-files.mjs");
  assert.deepEqual(readdirSync(join(root, "commands")).sort(), Object.keys(COMMANDS).map((c) => `${c}.md`).sort());
  for (const [name, c] of Object.entries(COMMANDS)) assert.equal(readFileSync(join(root, "commands", `${name}.md`), "utf8").replaceAll("\r\n", "\n"), commandText(c, ""), `${name}: run node scripts/plugin-files.mjs`);
  const [arg] = json(".mcp.json").mcpServers.brighella.args;
  assert.ok(existsSync(arg.replace("${CLAUDE_PLUGIN_ROOT}", root)));
  assert.equal(json(".claude-plugin/marketplace.json").plugins[0].name, "brighella");
});

test("setup with the plugin installed: no second server, no second set of commands", () => {
  const s = sandbox(), env = { ...s.env, HOME: s.home, USERPROFILE: s.home, FAKE_ARGS_FILE: join(s.root, "args.jsonl") };
  delete env.CLAUDE_CONFIG_DIR;
  mkdirSync(join(s.home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(s.home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "brighella@brighella": [{}] } }));
  const r = cli(env, "setup", "--yes", "--only", "claude");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plugin is installed/);
  assert.ok(!existsSync(join(s.home, ".claude", "commands", "brighella")));
  const calls = existsSync(env.FAKE_ARGS_FILE) ? readFileSync(env.FAKE_ARGS_FILE, "utf8") : "";
  assert.ok(!calls.includes("add-json"), calls);
});

test("the plugin alone starts and answers", async () => {
  const s = sandbox(), out = join(s.root, "plugin");
  mkdirSync(out);
  const before = readFileSync(join(root, "commands", "ask.md"), "utf8");
  assert.equal(spawnSync(process.execPath, [join(root, "scripts", "plugin-files.mjs"), out], { encoding: "utf8" }).status, 0);
  assert.equal(readFileSync(join(root, "commands", "ask.md"), "utf8").replaceAll("\r\n", "\n"), before.replaceAll("\r\n", "\n"));
  assert.ok(!existsSync(join(out, "bin")), "claude.ai refuses a bin/ folder");
  const [entry, ...args] = json(".mcp.json").mcpServers.brighella.args;
  const r = spawnSync(process.execPath, [entry.replace("${CLAUDE_PLUGIN_ROOT}", out), ...args], { env: s.env, encoding: "utf8", input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' });
  assert.match(r.stdout, /"ask_codex"/, r.stderr);
  // The page starts from the plugin alone too.
  const env = { ...s.env, DISPLAY: ":1", BRIGHELLA_BROWSER: process.execPath };
  for (const k of ["CI", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) delete env[k];
  const page = join(s.state, "watch.json");
  spawnSync(process.execPath, [join(out, "src", "main.mjs"), "serve", "--self", "claude"], { env, encoding: "utf8", input: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_jobs","arguments":{"open_page":true}}}\n' });
  for (let i = 0; i < 200 && !existsSync(page); i++) await new Promise((r) => setTimeout(r, 50));
  process.kill(JSON.parse(readFileSync(page, "utf8")).pid);
});
