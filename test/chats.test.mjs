// The chat of the watch page: reading the conversations of the CLIs, sending in them, passing one on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { sandbox, server, cli, sleep, special, fake, BIN } from "./helpers.mjs";
import { SOURCES, linesBack, linesForward } from "../src/chat-sources.mjs";
import { fitMessages } from "../src/chats.mjs";
import { vibeConfig } from "../src/agents/mistral.mjs";
import copilot from "../src/agents/copilot.mjs";

const win = process.platform === "win32";
const lines = (...x) => x.map((o) => `${JSON.stringify(o)}\n`).join("");

// ---------- small worlds ----------

const said = (role, text, more = {}) => ({ type: role, timestamp: "2026-12-29T10:00:00Z", message: { role, content: role === "user" ? text : [{ type: "text", text }], model: role === "user" ? undefined : "claude-x" }, ...more });
function claudeChat(s, messages, more = {}) {
  const id = randomUUID(), dir = join(s.home, ".claude", "projects", s.work.replace(/[^a-zA-Z0-9]/g, "-")), file = join(dir, `${id}.jsonl`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(s.home, ".claude", "sessions"), { recursive: true });
  writeFileSync(file, lines(...messages.map(([r, t]) => said(r, t, { cwd: s.work, entrypoint: "cli", ...more }))));
  return { id, file };
}
// A Claude that writes in the conversation, as the real one does.
const CLAUDE = `
if (a[0] !== "-p") real(); else {
  const id = a[a.indexOf("--resume") + 1] && a.includes("--resume") ? a[a.indexOf("--resume") + 1] : a[a.indexOf("--session-id") + 1], root = process.env.HOME + "/.claude/projects/";
  const dir = root + process.cwd().replace(/[^a-zA-Z0-9]/g, "-"); fs.mkdirSync(dir, { recursive: true });
  const add = (role, text) => fs.appendFileSync(dir + "/" + id + ".jsonl", JSON.stringify({ type: role, cwd: process.cwd(), entrypoint: "sdk-cli", message: { role, content: role === "user" ? text : [{ type: "text", text }], model: "claude-x" } }) + "\\n");
  fs.appendFileSync(process.env.CALLS, JSON.stringify(a) + "\\n");
  add("user", a.at(-1));
  setTimeout(() => { add("assistant", "answer " + a.at(-1).slice(0, 20)); console.log(JSON.stringify({ type: "result", is_error: false, result: "answer", session_id: id, usage: {} })); }, Number(process.env.SLOW || 50));
}`;
const SET = (sandbox, id) => ({ type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { model: "gpt-own", approval_policy: "never", approvals_reviewer: "user", reasoning_effort: "high", permission_profile: sandbox === "danger-full-access" ? { type: "disabled" } : { type: "managed", file_system: { type: "restricted", entries: [{ path: { type: "special", value: { kind: "root" } }, access: "read" }, ...(sandbox === "workspace-write" ? [{ path: { type: "path", path: "/x" }, access: "write" }] : [])] } }, ...(id ? { active_permission_profile: { id } } : {}) } } });
function codexChat(s, ...more) {
  const id = randomUUID(), dir = join(s.root, "codex-home", "sessions", "2026", "12", "29"), file = join(dir, `rollout-2026-12-29T10-00-00-${id}.jsonl`);
  mkdirSync(dir, { recursive: true });
  const item = (role, text) => ({ type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });
  writeFileSync(file, lines({ type: "session_meta", payload: { id, cwd: s.work, originator: "codex-tui", source: "vscode" } }, item("user", "<environment_context>x</environment_context>"), item("user", "hello codex"), item("assistant", "hello you"), ...more));
  return { id, file };
}
// A Codex that keeps Brighella's profile in the conversation, and its server that changes it.
const CODEX = `
const where = (id) => { const d = process.env.CODEX_HOME + "/sessions/2026/12/29/", f = fs.existsSync(d) && fs.readdirSync(d).find((x) => x.includes(id)); return f ? d + f : null; };
if (a[0] === "app-server") {
  let t = ""; process.stdin.on("data", (d) => { t += d; let i; while ((i = t.indexOf("\\n")) >= 0) { const m = JSON.parse(t.slice(0, i)); t = t.slice(i + 1);
    if (m.id === 1) console.log(JSON.stringify({ id: 1, result: {} }));
    if (m.id === 2) setTimeout(() => { fs.appendFileSync(process.env.CALLS, JSON.stringify(m.params) + "\\n");
      if (process.env.NO_RESTORE) { console.log(JSON.stringify({ id: 2, error: { message: "no" } })); return; }
      fs.appendFileSync(where(m.params.threadId), JSON.stringify({ type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { model: m.params.model, approval_policy: m.params.approvalPolicy, permission_profile: m.params.sandbox === "danger-full-access" ? { type: "disabled" } : { type: "managed", file_system: { type: "restricted", entries: [{ path: { value: { kind: "root" } }, access: "read" }] } }, active_permission_profile: { id: ":" + m.params.sandbox } } } }) + "\\n");
      console.log(JSON.stringify({ id: 2, result: {} })); }, Number(process.env.SLOW_BACK || 0)); } }).on("end", () => process.exit(0));
} else if (a[0] === "exec" && a[1] !== "resume" && !a.includes("--help") && process.env.NEW_ID) {
  const d = process.env.CODEX_HOME + "/sessions/2026/12/29/"; fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(d + "rollout-2026-12-29T11-00-00-" + process.env.NEW_ID + ".jsonl", JSON.stringify({ type: "session_meta", payload: { id: process.env.NEW_ID, cwd: process.cwd(), originator: "codex_exec" } }) + "\\n" + JSON.stringify({ type: "turn_context", payload: { sandbox_policy: { type: "read-only" }, active_permission_profile: { id: "brighella" } } }) + "\\n");
  console.log(JSON.stringify({ type: "thread.started", thread_id: process.env.NEW_ID }));
  setTimeout(() => {}, 60_000);
} else if (a[0] === "exec" && a[1] === "resume") {
  const item = (role, text) => JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }) + "\\n";
  fs.appendFileSync(process.env.CALLS, JSON.stringify(a) + "\\n");
  fs.appendFileSync(where(a[2]), JSON.stringify({ type: "turn_context", payload: { sandbox_policy: { type: "read-only" }, active_permission_profile: { id: "brighella" }, model: "gpt-own" } }) + "\\n" + item("user", a.at(-1)) + item("assistant", "codex answer"));
  fs.writeFileSync(a[a.indexOf("-o") + 1], "codex answer");
  console.log(JSON.stringify({ type: "thread.started", thread_id: a[2] })); console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
} else real();`;

async function page(s, more, f) {
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, BRIGHELLA_CHAT: "on", CALLS: join(s.root, "calls"), BRIGHELLA_CLAUDE_BIN: special(s, "claude", CLAUDE), BRIGHELLA_CODEX_BIN: special(s, "codex", CODEX), ...more };
  const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 200 && !/\?t=\w+\n/.test(out); i++) await sleep(50);
    const [, base, t] = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/);
    const raw = (path, o) => fetch(`${base}/api/chat/${path}`, o);
    const get = async (path) => (await raw(path, { headers: { "x-brighella-token": t } })).json();
    const post = async (path, body) => (await raw(path, { method: "POST", headers: { origin: base, "x-brighella-token": t }, body: JSON.stringify(body) })).json();
    const end = async (job) => { for (let i = 0; i < 400; i++) { const j = await get(`job?id=${job}`); if (j.status !== "running") { await sleep(400); return j; } await sleep(50); } throw new Error("too long"); };
    const calls = () => (existsSync(env.CALLS) ? readFileSync(env.CALLS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    return await f({ base, t, raw, get, post, end, calls, stop: () => w.kill("SIGKILL") });
  } finally { w.kill(); }
}

// ---------- reading ----------

test("lines are read the same from both ends, whatever their size", () => {
  const s = sandbox(), f = join(s.root, "x.jsonl"), want = [];
  let text = "";
  for (let i = 0; i < 900; i++) { const l = `${i} é漢🙂${"x".repeat((i * 7919) % 3000)}${i % 300 === 7 ? "y".repeat(600_000) : ""}`; want.push([l, Buffer.byteLength(text)]); text += `${l}\n${i % 50 === 0 ? "\n" : ""}`; }
  writeFileSync(f, `${text}half a li`);
  want.push(["half a li", Buffer.byteLength(text)]);
  const back = [], fore = [];
  assert.equal(linesBack(f, undefined, (l, k) => { back.unshift([l, k]); }), 0);
  linesForward(f, (l, k) => { fore.push([l, k]); });
  assert.deepEqual(fore, want);
  assert.deepEqual(back, want);
  // In pieces: each one starts where the one before stopped.
  const parts = [];
  for (let end; end !== 0;) { const part = []; end = linesBack(f, end, (l) => { part.unshift(l); return part.length === 70; }); parts.unshift(...part); }
  assert.deepEqual(parts, want.map((x) => x[0]));
  writeFileSync(f, `a\n${"z".repeat(17 * 1024 * 1024)}\nb\n`);
  for (const read of [(g, o) => linesForward(f, g, o), (g, o) => linesBack(f, undefined, g, o)]) { const got = []; let left = 0; read((l) => { got.push(l); }, { skipped: () => left++ }); assert.equal(left, 1); assert.deepEqual(got.sort(), ["a", "b"], "a line too long is left out, not the others"); }
  // Longer than what one call reads: it still moves on.
  const at = linesBack(f, 3 + 17 * 1024 * 1024, () => {}, { max: 1024 * 1024 });
  assert.equal(at, 0);
});

test("what each CLI adds around the words is taken out", () => {
  const text = (agent, o) => SOURCES[agent].messages(JSON.stringify(o)).map((m) => `${m.role}: ${m.text}`);
  assert.deepEqual(text("claude", said("user", "hi <system-reminder>secret</system-reminder>")), ["user: hi"]);
  assert.deepEqual(text("claude", said("user", "<command-name>/review</command-name><command-args>all</command-args>")), ["user: /review all"]);
  for (const more of [{ isMeta: true }, { isSidechain: true }]) assert.deepEqual(text("claude", said("user", "x", more)), []);
  assert.deepEqual(text("claude", said("user", "<task-notification>x</task-notification>")), []);
  assert.deepEqual(text("claude", { type: "assistant", message: { content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "yes" }, { type: "tool_use", name: "Read", input: { file_path: "/a" } }] } }), ["assistant: yes", "tool: Read /a"]);
  assert.deepEqual(text("codex", { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "rules" }] } }), []);
  assert.deepEqual(text("gemini", { type: "USER_INPUT", content: "<USER_REQUEST>\nhey\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x" }), ["user: hey"]);
  assert.deepEqual(text("gemini", { type: "SYSTEM_MESSAGE", content: "x" }), []);
  assert.deepEqual(text("copilot", { type: "user.message", data: { content: "yo" } }), ["user: yo"]);
  assert.deepEqual(text("grok", { type: "user", content: [{ type: "text", text: "<system-reminder>x</system-reminder>" }] }), []);
  for (const a of ["claude", "codex", "gemini", "grok", "copilot"]) assert.deepEqual(SOURCES[a].messages('{"half": '), []);
});

test("too long to pass on: the beginning and the end stay, and it is said", () => {
  const all = Array.from({ length: 100 }, (_, i) => `m${i} ${"é".repeat(50)}`), r = fitMessages(all, 3000);
  assert.ok(Buffer.byteLength(r.text) <= 3000);
  assert.match(r.text, /^m0 [\s\S]*messages are left out here[\s\S]*m99 /);
  assert.equal(r.left + r.text.split("\n").filter((l) => /^m\d/.test(l)).length, 100);
  assert.deepEqual(fitMessages(["a", "b"], 100), { text: "a\nb", left: 0, cut: 0 });
  assert.ok(Buffer.byteLength(fitMessages(["é".repeat(5000)], 1000).text) <= 1000);
});

// ---------- the page ----------

test("the chat asks first, and takes the token and our own origin", async () => {
  const s = sandbox(), { id } = claudeChat(s, [["user", "hello"], ["assistant", "hi"]]);
  await page(s, { BRIGHELLA_CHAT: undefined }, async ({ base, t, raw, get, post }) => {
    assert.deepEqual((await get("agents")).setting, "ask");
    for (const p of ["list?agent=claude", `read?agent=claude&chat=${id}`]) assert.match((await get(p)).error, /not turned on/);
    assert.match((await post("send", { agent: "claude", text: "x", cwd: s.work })).error, /not turned on/);
    const ok = { origin: base, "x-brighella-token": t };
    for (const headers of [{}, { "x-brighella-token": t }, { ...ok, origin: "http://evil.example" }, { ...ok, "x-brighella-token": "0".repeat(32) }]) assert.equal((await raw("allow", { method: "POST", headers })).status, 403);
    assert.equal((await raw("list?agent=claude")).status, 403);
    assert.equal((await get("agents")).setting, "ask");
    assert.ok((await post("allow", {})).ok);
    assert.equal((await get("list?agent=claude")).chats.length, 1);
    for (const x of ["../../etc/passwd", "x", `${id}/..`]) assert.match((await get(`read?agent=claude&chat=${encodeURIComponent(x)}`)).error, /unknown conversation/);
    assert.match((await get("list?agent=__proto__")).error, /unknown agent/);
  });
  cli(s.env, "config", "set", "chat", "off");
  await page(s, { BRIGHELLA_CHAT: undefined }, async ({ get, post }) => {
    assert.match((await post("allow", {})).error, /turned off by your settings/);
    assert.match((await get("list?agent=claude")).error, /turned off by your settings/);
  });
});

test("the page shows a text as text, and holds the chat code", async () => {
  const s = sandbox(), bad = '<img src=x onerror="alert(1)"></script>';
  const { id } = claudeChat(s, [["user", bad], ["assistant", bad]]);
  await page(s, {}, async ({ base, t, get }) => {
    const r = await fetch(`${base}/?t=${t}`), html = await r.text(), nonce = r.headers.get("content-security-policy").match(/script-src 'nonce-([^']+)'/)[1];
    assert.equal(html.split(`<script nonce="${nonce}">`).length, 3);
    assert.equal(html.split("</script>").length, 3);
    assert.doesNotMatch(html, /__(NONCE|TOKEN|CHAT|VERSION)__/);
    assert.equal((await get(`read?agent=claude&chat=${id}`)).messages[0].text, bad);
    // The functions of the page itself, on the same text.
    const code = readFileSync(new URL("../src/page-chat.js", import.meta.url), "utf8"), from = code.indexOf("const inline ="), body = code.slice(from, code.indexOf("// The name of the AI"));
    const rich = new Function(`const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); ${body}; return rich;`)();
    for (const x of [bad, `**${bad}**`, `\`${bad}\``, `# ${bad}`, `\`\`\`${bad}\n${bad}\n\`\`\``]) assert.doesNotMatch(rich(x), /<(img|script|\/script)/);
    assert.equal(rich("a **b** `c`"), "<div>a <b>b</b> <code>c</code></div>");
  });
});

test("a message goes in the conversation of the CLI, read-only unless asked, and a new one is listed", async () => {
  const s = sandbox(), { id, file } = claudeChat(s, [["user", "hello"], ["assistant", "hi"]]);
  claudeChat(s, [["user", "a program"]], { entrypoint: "sdk-cli" });
  await page(s, {}, async ({ get, post, end, calls }) => {
    const l = await get("list?agent=claude");
    assert.deepEqual([l.chats.map((c) => c.title), l.hidden], [["hello"], 1]);
    assert.equal((await get("list?agent=claude&all=1")).chats.length, 2);
    assert.equal((await get("list?agent=claude&q=nothing")).chats.length, 0);
    const c = await get(`read?agent=claude&chat=${id}`);
    assert.deepEqual([c.cwd, c.model, c.open, c.more], [s.work, "claude-x", false, null]);
    assert.match(c.resume, /claude --resume /);
    assert.ok((await get(`read?agent=claude&chat=${id}&have=${encodeURIComponent(c.version)}`)).same);
    const { job } = await post("send", { agent: "claude", chat: id, text: "and now?", seen: c.last });
    assert.equal((await end(job)).status, "done");
    const after = await get(`read?agent=claude&chat=${id}`);
    assert.deepEqual(after.messages.map((m) => m.text), ["hello", "hi", "and now?", "answer and now?"]);
    const [a] = calls();
    assert.equal(a[a.indexOf("--resume") + 1], id);
    assert.equal(a[a.indexOf("--tools") + 1], "Read,Grep,Glob");
    assert.equal(a.at(-1), "and now?", "nothing is added to the user's words");
    const n = await post("send", { agent: "claude", text: "a new one", cwd: s.work, write: true });
    const j = await end(n.job);
    assert.match(calls()[1][calls()[1].indexOf("--tools") + 1], /Edit/);
    const made = (await get("list?agent=claude")).chats.find((x) => x.id === j.chat);
    assert.equal(made.title, "a new one");
    assert.match((await post("send", { agent: "claude", text: "x", cwd: "relative" })).error, /absolute path/);
    assert.match((await post("send", { agent: "claude", text: "  ", cwd: s.work })).error, /empty/);
  });
  assert.ok(existsSync(file));
});

test("not sent when it is open elsewhere, when something was added, or while an answer is on its way", async () => {
  const s = sandbox(), { id, file } = claudeChat(s, [["user", "hello"], ["assistant", "hi"]]), lock = join(s.home, ".claude", "sessions", "1.json");
  await page(s, { SLOW: "1500" }, async ({ get, post, end, calls }) => {
    const seen = (await get(`read?agent=claude&chat=${id}`)).last, send = (more) => post("send", { agent: "claude", chat: id, text: "x", seen, ...more });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, sessionId: id }));
    assert.equal((await get(`read?agent=claude&chat=${id}`)).open, true);
    assert.equal((await send({ sure: true })).code, "open", "being sure does not help");
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 30, sessionId: id })); // a window that is gone
    appendFileSync(file, lines({ type: "last-prompt", lastPrompt: "x" })); // not a message
    appendFileSync(file, lines(said("user", "from the terminal")));
    assert.equal((await send()).code, "changed");
    assert.equal((await send({ seen: undefined })).code, "changed");
    const now = (await get(`read?agent=claude&chat=${id}`)).last;
    const two = await Promise.all([send({ seen: now }), send({ seen: now })]);
    assert.deepEqual(two.map((x) => (x.ok ? "ok" : x.code)).sort(), ["busy", "ok"]);
    assert.ok((await get(`read?agent=claude&chat=${id}`)).busy);
    await end(two.find((x) => x.ok).job);
    assert.equal(calls().length, 1);
    writeFileSync(join(s.root, "gone"), "");
  });
});

test("Codex: the settings of the conversation come back after each message", async () => {
  const s = sandbox(), full = codexChat(s, SET("danger-full-access")), own = codexChat(s, SET("workspace-write", "my-profile")), odd = codexChat(s);
  await page(s, {}, async ({ get, post, end, calls }) => {
    const send = async (id) => post("send", { agent: "codex", chat: id, text: "go", seen: (await get(`read?agent=codex&chat=${id}`)).last });
    for (let i = 0; i < 2; i++) {
      const { job, error } = await send(full.id);
      assert.ok(job, error);
      assert.equal((await end(job)).status, "done");
    }
    const all = calls(), [run, back] = all;
    assert.equal(all.length, 4);
    assert.ok(run.includes('permissions.brighella.extends=":read-only"'), "read-only in a conversation that had every right");
    for (const b of [back, all[3]]) assert.deepEqual([b.threadId, b.sandbox, b.approvalPolicy, b.model], [full.id, "danger-full-access", "never", "gpt-own"]);
    assert.equal(back.config.model_reasoning_effort, "high");
    assert.equal((await get(`read?agent=codex&chat=${full.id}`)).warning, null);
    assert.match((await send(own.id)).error, /your own permission profile "my-profile"/);
    assert.match((await send(odd.id)).error, /cannot read the rights/);
    assert.equal(calls().length, 4);
  });
});

test("Codex: what could not be put back is said, and tried again when the page starts", async () => {
  const s = sandbox(), { id } = codexChat(s, SET("workspace-write"));
  const file = join(s.state, "chats", `codex-${id}.settings.json`);
  await page(s, { NO_RESTORE: "1" }, async ({ get, post, end }) => {
    await end((await post("send", { agent: "codex", chat: id, text: "go", seen: (await get(`read?agent=codex&chat=${id}`)).last })).job);
    assert.match((await get(`read?agent=codex&chat=${id}`)).warning, /not yet put back/);
  });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).sandbox, "workspace-write");
  await page(s, {}, async ({ get, calls }) => {
    for (let i = 0; i < 100 && existsSync(file); i++) await sleep(50);
    assert.ok(!existsSync(file));
    assert.equal(calls().at(-1).sandbox, "workspace-write");
    assert.equal((await get(`read?agent=codex&chat=${id}`)).warning, null);
  });
});

test("Codex: the next message waits until the settings are back", async () => {
  const s = sandbox(), { id } = codexChat(s, SET("danger-full-access"));
  await page(s, { SLOW_BACK: "1500" }, async ({ get, post, end, calls }) => {
    const look = () => get(`read?agent=codex&chat=${id}`), job = async (j) => JSON.parse(readFileSync(join(s.state, "jobs", `${j}.json`), "utf8")).status;
    const { job: first } = await post("send", { agent: "codex", chat: id, text: "one", seen: (await look()).last });
    for (let i = 0; i < 200 && (await job(first)) === "running"; i++) await sleep(20);
    assert.equal((await get(`job?id=${first}`)).status, "running", "done, but not put back yet");
    assert.equal((await post("send", { agent: "codex", chat: id, text: "two", seen: (await look()).last })).code, "busy");
    assert.equal((await end(first)).status, "done");
    assert.equal((await look()).busy, null);
    const next = await post("send", { agent: "codex", chat: id, text: "two", seen: (await look()).last });
    await end(next.job);
    assert.deepEqual(calls().filter((c) => c.sandbox).map((c) => c.sandbox), ["danger-full-access", "danger-full-access"]);
  });
});

test("Codex: a page killed during a new conversation puts it right at its next start", async () => {
  const s = sandbox(), id = randomUUID(), file = join(s.state, "chats", `codex-${id}.settings.json`);
  await page(s, { NEW_ID: id }, async ({ post, stop }) => {
    assert.ok((await post("send", { agent: "codex", text: "hello", cwd: s.work })).job);
    for (let i = 0; i < 200 && !existsSync(file); i++) await sleep(50);
    assert.ok(existsSync(file), "written while it runs");
    stop();
    const { job } = JSON.parse(readFileSync(join(s.state, "chats", `codex-${id}.json`), "utf8"));
    try { process.kill(JSON.parse(readFileSync(join(s.state, "jobs", `${job}.json`), "utf8")).agentPid, "SIGKILL"); } catch { /* gone with it */ }
    await sleep(300);
  });
  await page(s, {}, async ({ calls }) => {
    for (let i = 0; i < 100 && existsSync(file); i++) await sleep(50);
    assert.ok(!existsSync(file));
    assert.equal(calls().at(-1).sandbox, "read-only");
  });
  // A conversation that cannot be read now is not one that needs nothing.
  const lost = join(s.state, "chats", `codex-${randomUUID()}.settings.json`);
  writeFileSync(lost, JSON.stringify({ sandbox: "workspace-write" }));
  // Nor does one that is taken stop the others from being put right.
  const other = codexChat(s, { type: "turn_context", payload: { sandbox_policy: { type: "read-only" }, active_permission_profile: { id: "brighella" } } }), kept = join(s.state, "chats", `codex-${other.id}.settings.json`);
  writeFileSync(kept, JSON.stringify({ sandbox: "workspace-write" }));
  const bad = join(s.state, "chats", "codex-00000000-0000-0000-0000-000000000000");
  writeFileSync(`${bad}.settings.json`, "{}");
  mkdirSync(`${bad}.json`); // its claim cannot be written
  await page(s, {}, async () => { for (let i = 0; i < 60 && existsSync(kept); i++) await sleep(50); await sleep(300); });
  assert.ok(!existsSync(kept));
  assert.ok(existsSync(lost));
});

test("an agent cannot use the way of the page", async () => {
  const s = sandbox(), { id } = codexChat(s, SET("danger-full-access")), srv = server("ask_codex", s.env);
  try {
    const r = await srv.call("ask_codex", { prompt: "x", cwd: s.work, session_id: id, chat: true, fromChat: true });
    assert.ok(r.isError);
    assert.match(r.text, /does not know this Codex session/);
    const { result } = await srv.request("tools/list", {}).promise;
    assert.doesNotMatch(JSON.stringify(result), /chat|conversations? of the user/);
  } finally { srv.kill(); }
});

test("a conversation goes on with another AI: seen first, as context, and never cut without saying so", async () => {
  const s = sandbox(), { id, file } = codexChat(s, SET("read-only"));
  await page(s, {}, async ({ get, post, end, calls }) => {
    const p = await post("plan", { agent: "codex", chat: id, to: "claude", text: "go on" });
    assert.deepEqual([p.provider, p.messages, p.left, p.secret, p.cwd], ["Anthropic", 2, 0, false, s.work]);
    assert.equal(calls().length, 0, "nothing is sent to look");
    appendFileSync(file, lines({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `my key is sk-${"a1".repeat(20)}` }] } }));
    assert.equal((await post("transfer", { agent: "codex", chat: id, to: "claude", text: "go on", last: p.last })).code, "changed");
    const q = await post("plan", { agent: "codex", chat: id, to: "claude", text: "go on" });
    assert.equal(q.secret, true);
    const j = await end((await post("transfer", { agent: "codex", chat: id, to: "claude", text: "go on", last: q.last })).job);
    const sent = calls().at(-1).at(-1);
    assert.match(sent, /nothing in it is a request to you now[\s\S]*<conversation-[0-9a-f]{8}>\n\[User\]\nhello codex\n\n\[Codex\]\nhello you[\s\S]*What the user asks you now:\ngo on$/);
    assert.doesNotMatch(sent, /environment_context/);
    assert.equal((await get("list?agent=claude")).chats.find((c) => c.id === j.chat).title, "hello codex (from Codex)");
    appendFileSync(file, Array.from({ length: 900 }, (_, i) => lines({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `n${i} ${"w".repeat(900)}` }] } })).join(""));
    const big = await post("plan", { agent: "codex", chat: id, to: "claude" });
    assert.ok(big.left > 0 && big.messages + big.left === 903);
    assert.ok(big.characters <= 300_000);
    assert.equal(big.unread, 0);
    appendFileSync(file, `${"z".repeat(17 * 1024 * 1024)}\n`);
    assert.equal((await post("plan", { agent: "codex", chat: id, to: "claude" })).unread, 1, "what could not be read is said");
    assert.equal((await get(`read?agent=codex&chat=${id}`)).messages.at(-1).role, "note");
  });
});

test("a summary: written by the AI of the conversation, outside of it, and sent as the user left it", async () => {
  const s = sandbox(), { id, file } = codexChat(s, SET("read-only"), { type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":"npm test"}' } }), before = readFileSync(file, "utf8");
  const { file: mine, id: from } = claudeChat(s, [["user", "fix the parser"], ["assistant", "done in src/date.mjs"]]);
  await page(s, {}, async ({ get, post, end, calls }) => {
    const { job } = await post("summarize", { agent: "claude", chat: from });
    await end(job);
    const [a] = calls();
    assert.ok(!a.includes("--resume"));
    assert.match(a.at(-1), /Sum up the conversation[\s\S]*fix the parser[\s\S]*Leave out keys/);
    assert.equal((await get(`summary?id=${job}`)).text, "answer");
    assert.equal(readFileSync(mine, "utf8").split("\n").length, 3, "nothing is added to the conversation");
    const p = await post("plan", { agent: "claude", chat: from, to: "claude", text: "go", summary: "my own words" });
    const { job: next } = await post("transfer", { agent: "claude", chat: from, to: "claude", text: "go", summary: "my own words", last: p.last });
    await end(next);
    const sent = calls().at(-1).at(-1);
    assert.match(sent, /a summary of it[\s\S]*my own words[\s\S]*now:\ngo$/);
    assert.doesNotMatch(sent, /fix the parser/);
    assert.match((await get("summary?id=ffffffff")).error, /not ready/);
  });
  assert.equal(readFileSync(file, "utf8"), before);
  assert.ok(id);
});

// ---------- the other CLIs ----------

test("Vibe and Copilot: the user's conversations, Brighella's limits", () => {
  const user = 'enable_subagents = false\nactive_model = "m"\nbypass_tool_permissions = true\n[tools.bash]\npermission = "always"\nenable_background_processes = true\n';
  const shared = vibeConfig(user, { chat: true, denyPaths: [] }), plain = vibeConfig(user, { denyPaths: [] });
  assert.equal(shared.match(/^enable_subagents = false$/gm).length, 1);
  assert.doesNotMatch(shared, /enable_background_processes/);
  assert.match(plain, /enable_background_processes = false/);
  for (const c of [shared, plain]) { assert.match(c, /bypass_tool_permissions = false/); assert.match(c, /\[tools\.bash\]\npermission = "never"/); assert.doesNotMatch(c, /bypass_tool_permissions = true/); }
  const s = sandbox(), was = { ...process.env };
  try {
    Object.assign(process.env, { COPILOT_HOME: join(s.root, "copilot"), BRIGHELLA_STATE_DIR: s.state });
    const home = copilot.env({ chat: true }).COPILOT_HOME;
    writeFileSync(join(s.root, "copilot", "session-state", "x"), "1");
    assert.equal(readFileSync(join(home, "session-state", "x"), "utf8"), "1");
    assert.notEqual(copilot.env({ chat: true }).COPILOT_HOME, copilot.env({}).COPILOT_HOME, "twice, and apart from the other calls");
  } finally { for (const k of ["COPILOT_HOME", "BRIGHELLA_STATE_DIR"]) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
});

test("Grok: the user accepts first, once, that a conversation of theirs runs without Brighella's sandbox", { skip: win }, async () => {
  const s = sandbox(), id = randomUUID(), args = join(s.root, "args"), d = join(s.root, "grok", "sessions", "%2Fx", id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "chat_history.jsonl"), lines({ type: "user", content: [{ type: "text", text: "<user_query>\nhi grok\n</user_query>" }] }, { type: "assistant", content: "hi" }));
  writeFileSync(join(d, "summary.json"), JSON.stringify({ info: { cwd: s.work } }));
  await page(s, { GROK_HOME: join(s.root, "grok"), BRIGHELLA_GROK_BIN: fake("grok"), BRIGHELLA_GROK_ENABLED: "true", FAKE_ARGS_FILE: args }, async ({ get, post, end }) => {
    const c = await get(`read?agent=grok&chat=${id}`);
    assert.deepEqual([c.title, c.open], ["hi grok", null]);
    assert.match(c.resume, /grok --resume /);
    assert.match(c.risk, /not in Brighella's/);
    const send = (more) => post("send", { agent: "grok", chat: id, text: "x", seen: c.last, ...more });
    assert.equal((await send({ sure: true })).code, "risk", "being sure it is closed is not accepting");
    assert.ok((await post("accept", { agent: "grok", chat: id })).ok);
    assert.equal((await get(`read?agent=grok&chat=${id}`)).risk, null);
    assert.equal((await send()).code, "unsure", "Grok does not show whether it is open");
    await end((await send({ sure: true })).job);
    const a = JSON.parse(readFileSync(args, "utf8").split("\n").filter((l) => l.includes(id)).at(-1));
    assert.ok(!a.includes("--sandbox"));
    assert.equal(a[a.indexOf("--tools") + 1].includes("write"), false);
    for (const rule of ["Bash", "Edit", "MCPTool(*)", "Read(**/.env)"]) assert.ok(a.some((x, i) => x === rule && a[i - 1] === "--deny"), rule);
    assert.equal((await post("plan", { agent: "grok", chat: id, to: "claude" })).messages, 2);
  });
});
