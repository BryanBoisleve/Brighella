// Live checks of expect, jury, relay, recipes, images, short answers and the automatic review with
// the real Codex and Claude Code. Run alone with `node test/live-teamwork.mjs [name]`. Another pair:
// LIVE_AGENTS=gemini,codex (the first one works, the second one checks).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { server, BIN, jobId } from "./helpers.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brighella-teamwork-")));
const env = { ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CONFIG_DIR: join(root, "config"), BRIGHELLA_STATE_DIR: join(root, "state") };
for (const k of ["CLAUDECODE", "BRIGHELLA_DEPTH", "BRIGHELLA_JOB"]) delete env[k];
const cwd = join(root, "repo"), file = join(cwd, "mean.mjs");
const code = "// Average of a list of numbers.\nexport function mean(xs) {\n  let sum = 0;\n  for (let i = 0; i <= xs.length; i++) sum += xs[i];\n  return sum / xs.length;\n}\n";
const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd });
spawnSync("git", ["init", "-q", cwd]);
writeFileSync(file, code); git("add", "-A"); git("commit", "-qm", "x");

// A 64 x 64 plain red PNG.
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); };
const head = Buffer.alloc(13); head.writeUInt32BE(64, 0); head.writeUInt32BE(64, 4); head.set([8, 2, 0, 0, 0], 8);
const png = join(cwd, "color.png");
const image = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(64).fill(Buffer.concat([Buffer.from([0]), Buffer.concat(Array(64).fill(Buffer.from([220, 20, 20])))]))))), chunk("IEND", Buffer.alloc(0))]);

const [A, B] = (process.env.LIVE_AGENTS || "codex,claude").split(","), LABEL = { codex: "Codex", claude: "Claude", gemini: "Gemini", mistral: "Mistral" };
const srv = server(`ask_${A},ask_${B}`, env);
const only = process.argv[2];
const step = async (name, f) => {
  if (only && !name.startsWith(only)) return;
  const t0 = Date.now();
  try { await f(); console.log(`ok    ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); }
  catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};
const ask = async (tool, args) => { const r = await srv.call(tool, { cwd, ...args }); if (process.env.SHOW) console.log(r.text, "\n========"); assert.ok(!r.isError, r.text); return r.text; };

await step("expect: checked by the other agent", async () => {
  const t = await ask(`ask_${A}`, { review_by: B, prompt: "Fix the loop bound bug in mean.mjs.", patch: true, expect: ["the loop stops before xs.length", "mean([]) throws a RangeError"] });
  assert.match(t, new RegExp(`^## Expected result: 2/2 met \\(checked by ${LABEL[B]}, [12] tr`));
  assert.equal(readFileSync(file, "utf8"), code);
});
await step("jury: marks and a ranking", async () => assert.match(await ask("ask_team", { mode: "jury", prompt: "What should mean([]) return in a small library? At most 60 words." }), /\n1\. (Codex|Claude|Gemini|Mistral): \d/));
await step("relay: plan, code, review", async () => {
  assert.match(await ask("ask_team", { mode: "relay", prompt: "Fix the loop bound bug in mean.mjs." }), /mean\.mjs[\s\S]*relay: 3\/3 steps/);
  assert.equal(readFileSync(file, "utf8"), code);
});
await step("recipe: find-bug", async () => { await ask("run_recipe", { name: "find-bug", input: "mean([1, 2]) returns NaN" }); });
await step("images: both agents see the color", async () => {
  writeFileSync(png, image);
  for (const tool of [`ask_${A}`, `ask_${B}`]) assert.match(await ask(tool, { prompt: "What is the color of this image? One word.", images: [png], level: "quick" }), /red/i, tool);
  rmSync(png);
});
await step("short: a summary, the rest on demand", async () => {
  const t = await ask(`ask_${A}`, { prompt: "Explain in detail how mean.mjs works and what is wrong, with a test plan.", short: true });
  assert.match(t, /\[Short version/);
  assert.ok((await ask("get_job", { job_id: jobId(t) })).length > t.length);
});
await step("auto-review: a real Claude Code turn is reviewed", async () => {
  const settings = join(root, "settings.json"), out = join(root, "hook.txt"), bin = `'${process.execPath}' '${BIN}' review-hook`;
  writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `${bin} | tee -a '${out}'`, timeout: 300 }] }] } }));
  writeFileSync(out, "");
  const r = spawnSync("claude", ["-p", "--settings", settings, "--permission-mode", "acceptEdits", "--model", "haiku", "In mean.mjs, add an exported function max(xs) written exactly as: export function max(xs) { let m = 0; for (const x of xs) if (x > m) m = x; return m; }  Do not change anything else, even if you see a bug."], { cwd, env: { ...env, BRIGHELLA_AUTO_REVIEW_BY: A }, encoding: "utf8", input: "", timeout: 600_000 });
  const hook = readFileSync(out, "utf8");
  if (process.env.SHOW) console.log(r.stdout, "\n--- hook:", hook);
  assert.equal(r.status, 0, r.stderr);
  assert.match(hook, /"decision":"block"/);
  assert.equal(hook.trim().split("\n").length, 1, "once per turn");
});
srv.kill();
rmSync(root, { recursive: true, force: true });
process.exit(process.exitCode || 0);
