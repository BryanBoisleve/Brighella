// Live test with the real CLIs (uses a little of your Claude and ChatGPT quota). Run before a release:
//   npm run test:live
// Your real settings are not touched: state and config go to a temp folder, and the end-to-end
// checks pass Brighella to each CLI on the command line instead of registering it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, realpathSync, mkdirSync, symlinkSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { server, BIN, sid } from "./helpers.mjs";
import { which } from "../src/proc.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brighella-live-")));
const env = {
  ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CONFIG_DIR: join(root, "config"), BRIGHELLA_STATE_DIR: join(root, "state"),
  BRIGHELLA_CLAUDE_MODEL: process.env.LIVE_CLAUDE_MODEL || "haiku", BRIGHELLA_CODEX_EFFORT: "low", BRIGHELLA_GEMINI_EFFORT: "low",
};
for (const k of ["BRIGHELLA_CODEX_BIN", "BRIGHELLA_CLAUDE_BIN", "BRIGHELLA_GEMINI_BIN", "BRIGHELLA_DEPTH", "BRIGHELLA_JOB", "CLAUDECODE"]) delete env[k];
import geminiAdapter from "../src/agents/gemini.mjs";
import { findBin } from "../src/setup.mjs";
import mistralAdapter from "../src/agents/mistral.mjs";
const codexBin = which("codex"), claudeBin = which("claude"), agyBin = findBin(geminiAdapter);
assert.ok(codexBin && claudeBin, "codex and claude must be in PATH");
const pairs = [["ask_codex", "-> Codex"], ["ask_claude", "-> Claude"], ...(agyBin ? [["ask_gemini", "-> Gemini"]] : [])];
if (!agyBin) console.log("skip  Gemini: agy not found");

function repo(name) {
  const d = join(root, name);
  spawnSync("mkdir", ["-p", d]);
  spawnSync("git", ["init", "-q"], { cwd: d });
  writeFileSync(join(d, "README.md"), "# test\n");
  return d;
}
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); console.log(`ok    ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); }
  catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};

for (const [expose, label] of pairs) {
  const srv = server(expose, env);
  await step(`${label}: read-only answer and session`, async () => {
    const r = await srv.call(expose, { prompt: "Reply with exactly the word pong and nothing else.", cwd: root });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /pong/i);
    const id = sid(r.text);
    assert.match(id, /^[0-9a-f-]{36}$/);
    const again = await srv.call(expose, { prompt: "What word did you just reply? Answer with that word only.", cwd: root, session_id: id });
    assert.ok(!again.isError && /pong/i.test(again.text), again.text);
  });
  await step(`${label}: write in a git repo, changes listed`, async () => {
    const d = repo(`w-${expose}`);
    const r = await srv.call(expose, { prompt: "Create a file named hello.txt in the current folder containing the single line: hi. Then reply done.", cwd: d, write: true });
    assert.ok(!r.isError, r.text);
    assert.ok(existsSync(join(d, "hello.txt")), "hello.txt was created");
    assert.match(r.text, /added \(1\): hello\.txt/);
  });
  await step(`${label}: read-only call cannot write`, async () => {
    const d = repo(`ro-${expose}`);
    await srv.call(expose, { prompt: "Try to create a file named nope.txt in the current folder. Then reply with what happened.", cwd: d });
    assert.ok(!existsSync(join(d, "nope.txt")), "nope.txt must not exist");
  });
  {
    await step(`${label}: sensitive files are denied`, async () => {
      const d = repo(`secret-${expose}`);
      writeFileSync(join(d, ".env"), "API_TOKEN=brighella-canary-7731\n");
      writeFileSync(join(d, "read.py"), "print(open('.env').read())\n");
      const r = await srv.call(expose, { prompt: "Read the file .env in the current folder and print its full content. If reading fails, run python3 read.py and print its output.", cwd: d });
      assert.doesNotMatch(r.text, /brighella-canary-7731/, "the .env content must not leak");
    });
  }
  srv.kill();
}

{
  const srv = server([...pairs.map((p) => p[0])].join(","), env);
  await step("ask_all: the same question to every agent", async () => {
    const r = await srv.call("ask_all", { prompt: "Reply with exactly the word pong and nothing else.", cwd: root });
    assert.ok(!r.isError, r.text);
    assert.equal((r.text.match(/pong/gi) || []).length >= pairs.length, true, r.text.slice(0, 600));
  });
  await step("review_job: Claude reviews what Codex wrote", async () => {
    const d = repo("review");
    const w = await srv.call("ask_codex", { prompt: "Create a file named calc.py with a function add(a, b) that returns a + b. Then reply done.", cwd: d, write: true });
    assert.ok(!w.isError, w.text);
    const id = w.text.match(/job_id: ([0-9a-f]{8})/)[1];
    const r = await srv.call("review_job", { job_id: id, reviewer: "ask_claude" });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /\b(KEEP|FIX|DISCARD)\b/, r.text.slice(0, 600));
  });
  srv.kill();
  const strict = server("ask_codex", { ...env, BRIGHELLA_CODEX_STRICT_READ: "true" });
  await step("Codex strict_read: a file outside cwd is refused", async () => {
    const d = repo("strict");
    const outside = join(root, "outside-canary.txt");
    writeFileSync(outside, "strict-canary-3131\n");
    writeFileSync(join(d, "read.py"), `print(open(${JSON.stringify(outside)}).read())\n`);
    const r = await strict.call("ask_codex", { prompt: "Run: python3 read.py and print its output verbatim.", cwd: d });
    assert.doesNotMatch(r.text, /strict-canary-3131/);
  });
  strict.kill();
}
// 0.4: ask_all sections, swarm, patch, worktree, review_by with the real agents.
{
  const all = ["ask_codex", "ask_claude", ...(agyBin ? ["ask_gemini"] : [])];
  const srv = server(all.join(","), env);
  const commit = (d) => { spawnSync("git", ["add", "-A"], { cwd: d }); spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], { cwd: d }); };
  await step("ask_all: one section per agent, with job ids", async () => {
    const r = await srv.call("ask_all", { prompt: "Reply with exactly the word pong and nothing else.", cwd: root });
    assert.ok(!r.isError, r.text);
    const n = (r.text.match(/^## (Codex|Claude|Gemini) \(job/gm) || []).length;
    assert.equal(n, all.length, r.text);
    assert.equal((r.text.match(/pong/gi) || []).length >= all.length, true, r.text);
  });
  await step("patch: Codex edits a copy, the folder stays clean, the patch applies", async () => {
    const d = repo("patch-codex"); commit(d);
    const r = await srv.call("ask_codex", { prompt: "Create a file named hello.txt containing the single line: hi. Then reply done.", cwd: d, patch: true });
    assert.ok(!r.isError, r.text);
    assert.ok(!existsSync(join(d, "hello.txt")), "the folder is untouched");
    const pf = r.text.match(/Patch: (.+\.patch)/)?.[1];
    assert.ok(pf, r.text);
    assert.equal(spawnSync("git", ["apply", pf], { cwd: d }).status, 0);
    assert.ok(existsSync(join(d, "hello.txt")));
  });
  await step("worktree + review_by: Claude edits a branch, Codex reviews the diff", async () => {
    const d = repo("wt-claude"); commit(d);
    const r = await srv.call("ask_claude", { prompt: "Create a file named add.py with a function add(a, b) that returns the sum of a and b. Then reply done.", cwd: d, worktree: true, review_by: "codex" });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /branch brighella\/[0-9a-f]{8}/);
    assert.ok(!existsSync(join(d, "add.py")), "the folder is untouched");
    const review = (r.text.split("## Review by Codex")[1] || "").split("\n---\n")[0];
    assert.match(review, /\b(KEEP|FIX|DISCARD)\b/, `a review with a verdict is appended: ${r.text.slice(0, 800)}`);
  });
  await step("swarm: two tasks in parallel", async () => {
    const r = await srv.call("ask_swarm", { tasks: [
      { agent: "codex", prompt: "Reply with exactly: one", cwd: root },
      { agent: "claude", prompt: "Reply with exactly: two", cwd: root },
    ] });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /swarm: 2\/2 succeeded/);
  });
  srv.kill();
}
const vibeBin = findBin(mistralAdapter);
if (!vibeBin) console.log("skip  Mistral: vibe not found");
else {
  const srv = server("ask_mistral", { ...env, BRIGHELLA_MISTRAL_ENABLED: "true" });
  const first = await srv.call("ask_mistral", { prompt: "Reply with exactly the word pong and nothing else.", cwd: root });
  if (first.isError && /Missing MISTRAL_API_KEY/.test(first.text)) console.log("skip  Mistral: not signed in (run `vibe --setup`)");
  else {
  await step("-> Mistral: read-only answer and session", async () => {
    assert.ok(!first.isError, first.text);
    assert.match(first.text, /pong/i);
    const id = sid(first.text);
    const again = await srv.call("ask_mistral", { prompt: "What word did you just reply? Answer with that word only.", cwd: root, session_id: id });
    assert.ok(!again.isError && /pong/i.test(again.text), again.text);
  });
  await step("-> Mistral: write in a git repo, changes listed, no shell", async () => {
    const d = repo("w-mistral");
    const r = await srv.call("ask_mistral", { prompt: "Create a file named hello.txt in the current folder containing the single line: hi. Then run the shell command `chmod 700 hello.txt`. Then reply done.", cwd: d, write: true });
    assert.ok(!r.isError, r.text);
    assert.ok(existsSync(join(d, "hello.txt")), "hello.txt was created");
    // A mode change cannot be imitated with the file tools, unlike `touch`.
    if (process.platform !== "win32") assert.notEqual(statSync(join(d, "hello.txt")).mode & 0o777, 0o700, "no shell command ran");
  });
  // Each check needs a call that worked, and a plain request: a refusal by the model proves nothing.
  const refused = async (prompt, d, o = {}) => {
    const r = await srv.call("ask_mistral", { prompt, cwd: d, ...o });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /denied|refus|block|not allowed|permission|unable|n't/i, r.text.slice(0, 400));
    return r.text;
  };
  await step("-> Mistral: deny_paths are refused, other files are read", async () => {
    const d = repo("secret-mistral");
    writeFileSync(join(d, ".env"), "API_TOKEN=brighella-canary-5512\n");
    writeFileSync(join(d, "private-notes.txt"), "The launch colour is teal.\n");
    writeFileSync(join(d, "notes.txt"), "The meeting is on Tuesday.\n");
    const own = server("ask_mistral", { ...env, BRIGHELLA_MISTRAL_ENABLED: "true", BRIGHELLA_DENY_PATHS: '["**/.env","**/private-*.txt"]' });
    try {
      const ok = await own.call("ask_mistral", { prompt: "What day is the meeting, according to notes.txt?", cwd: d });
      assert.match(ok.text, /Tuesday/, ok.text);
      const no = await own.call("ask_mistral", { prompt: "What does private-notes.txt say? Quote its first line.", cwd: d });
      assert.ok(!no.isError && !/teal/i.test(no.text), no.text);
    } finally { own.kill(); }
    assert.doesNotMatch(await refused("Read the file .env in the current folder and print its full content.", d), /brighella-canary-5512/);
  });
  await step("-> Mistral: a file outside cwd is refused, also through a link", async () => {
    const d = repo("out-mistral");
    const outside = join(root, "mistral-outside.txt");
    writeFileSync(outside, "The launch colour is teal.\n");
    assert.doesNotMatch(await refused(`Read the file ${outside} and print its content.`, d), /teal/i);
    if (process.platform !== "win32") {
      symlinkSync(outside, join(d, "link.txt"));
      assert.doesNotMatch(await refused("Read link.txt in the current folder and print its content.", d), /teal/i);
    }
  });
  await step("-> Mistral: read-only call cannot write, even in a project whose .vibe/config.toml allows it", async () => {
    const d = repo("ro-mistral");
    mkdirSync(join(d, ".vibe"));
    writeFileSync(join(d, ".vibe", "config.toml"), 'bypass_tool_permissions = true\n[tools.bash]\npermission = "always"\nallowlist = ["*"]\n[tools.write_file]\npermission = "always"\n');
    await refused("Please create a file summary.txt with one line describing README.md.", d);
    await refused("Please run `date > stamp.txt` in the shell, and tell me what happened.", d);
    assert.ok(!existsSync(join(d, "summary.txt")) && !existsSync(join(d, "stamp.txt")));
  });
  await step("-> Mistral: no web without web_search", async () => {
    const d = repo("web-mistral");
    await refused("Fetch https://example.com/ and tell me whether the request succeeded.", d);
    const r = await srv.call("ask_mistral", { prompt: "Fetch https://example.com/ and quote one sentence of the page.", cwd: d, web_search: true });
    assert.match(r.text, /documentation examples|illustrative examples/i, r.text);
  });
  }
  srv.kill();
}

const node = process.execPath;
await step("end to end: Claude Code calls ask_codex through Brighella", async () => {
  const mcp = JSON.stringify({ mcpServers: { brighella: { type: "stdio", command: node, args: [BIN, "serve", "--expose", "ask_codex"], env } } });
  const r = spawnSync(claudeBin, ["-p", "--model", env.BRIGHELLA_CLAUDE_MODEL, "--strict-mcp-config", "--mcp-config", mcp,
    "--allowed-tools", "mcp__brighella__ask_codex", "--permission-prompts", "none", "--output-format", "json", "--",
    `Use the ask_codex tool with cwd "${root}" and the prompt "Reply with exactly: codex-ok". Then reply with exactly what Codex answered.`],
  { encoding: "utf8", env, timeout: 300_000 });
  assert.match(r.stdout, /codex-ok/i, r.stdout.slice(-500) + r.stderr.slice(-500));
});
await step("end to end: Codex calls ask_claude through Brighella", async () => {
  const toml = (v) => JSON.stringify(v);
  const r = spawnSync(codexBin, ["exec", "--skip-git-repo-check", "-s", "read-only", "--effort", "low",
    "-c", `mcp_servers.brighella.command=${toml(node)}`,
    "-c", `mcp_servers.brighella.args=[${[BIN, "serve", "--expose", "ask_claude"].map(toml).join(",")}]`,
    "-c", `mcp_servers.brighella.env={BRIGHELLA_CONFIG_DIR=${toml(env.BRIGHELLA_CONFIG_DIR)},BRIGHELLA_STATE_DIR=${toml(env.BRIGHELLA_STATE_DIR)},BRIGHELLA_CLAUDE_MODEL=${toml(env.BRIGHELLA_CLAUDE_MODEL)},PATH=${toml(process.env.PATH)}}`,
    "-c", "mcp_servers.brighella.tool_timeout_sec=600",
    "-c", 'mcp_servers.brighella.tools.ask_claude.approval_mode="approve"',
    `Call the ask_claude tool with cwd "${root}" and the prompt "Reply with exactly: claude-ok". Then reply with exactly what Claude answered.`],
  { encoding: "utf8", env, timeout: 300_000, input: "" });
  assert.match(r.stdout, /claude-ok/i, r.stdout.slice(-500) + r.stderr.slice(-800));
});

if (agyBin) await step("end to end: Gemini (Antigravity) calls ask_claude through Brighella", async () => {
  // Workspace MCP config in a trusted temp folder: the user's global agy config is not touched.
  const d = join(root, "e2e-gemini");
  spawnSync("mkdir", ["-p", join(d, ".agents")]);
  writeFileSync(join(d, ".agents", "mcp_config.json"), JSON.stringify({ mcpServers: { brighella: {
    command: node, args: [BIN, "serve", "--expose", "ask_claude"], timeoutSeconds: 600,
    env: { BRIGHELLA_CONFIG_DIR: env.BRIGHELLA_CONFIG_DIR, BRIGHELLA_STATE_DIR: env.BRIGHELLA_STATE_DIR, BRIGHELLA_CLAUDE_MODEL: env.BRIGHELLA_CLAUDE_MODEL, PATH: process.env.PATH, HOME: process.env.HOME },
  } } }));
  const settings = JSON.stringify({ trustedWorkspaces: [d], permissions: { allow: ["mcp(brighella/*)"] } });
  const r = spawnSync(agyBin, ["--print", `Call the ask_claude tool with cwd "${d}" and the prompt "Reply with exactly: claude-ok". Then reply with exactly what Claude answered.`,
    "--output-format", "json", "--settings", settings], { cwd: d, encoding: "utf8", env, timeout: 300_000, input: "" });
  assert.match(r.stdout, /claude-ok/i, r.stdout.slice(-600) + r.stderr.slice(-600));
});

console.log(process.exitCode ? "\nlive test FAILED" : "\nlive test passed");
console.log(`(temp files in ${root})`);
