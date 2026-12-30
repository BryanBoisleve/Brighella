// The chat of 1.4: files, several AIs, the search in the messages, named choices of tools, going on when
// a quota is used up. And the scheduled tasks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { cli, sandbox, sleep, special, BIN } from "./helpers.mjs";
import { snippet } from "../src/search.mjs";
import { dueNow, lastSlot, nextSlot } from "../src/tasks.mjs";

// A conversation of Claude Code, and a Claude that writes in it as the real one does.
function chat(s, messages) {
  const id = randomUUID(), dir = join(s.home, ".claude", "projects", s.work.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(s.home, ".claude", "sessions"), { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), messages.map((m) => (typeof m === "string" ? `${m}\n` : `${JSON.stringify({ type: m[0], cwd: s.work, entrypoint: "cli", message: { role: m[0], content: [{ type: "text", text: m[1] }] } })}\n`)).join(""));
  return id;
}
const CLAUDE = `if (a[0] !== "-p") real(); else {
  fs.appendFileSync(process.env.CALLS, JSON.stringify(a) + "\\n");
  const id = a[a.indexOf("--session-id") + 1];
  if (process.env.EMPTY && !a.join(" ").includes("sum")) { console.log(JSON.stringify({ type: "result", is_error: true, result: "You've hit your usage limit", session_id: id })); process.exitCode = 1; }
  else console.log(JSON.stringify({ type: "result", is_error: false, result: "answer", session_id: id, usage: {} })); }`;
async function page(s, more, f) {
  const env = { ...s.env, HOME: s.home, USERPROFILE: s.home, BRIGHELLA_CHAT: "on", CALLS: join(s.root, "calls"), BRIGHELLA_CLAUDE_BIN: special(s, "claude", CLAUDE), ...more };
  const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    w.stdout.on("data", (d) => (out += d));
    for (let i = 0; i < 200 && !/\?t=\w+\n/.test(out); i++) await sleep(50);
    const [, base, t] = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?t=(\w+)/), headers = { origin: base, "x-brighella-token": t };
    const raw = (path, o) => fetch(`${base}/api/${path}`, o);
    const get = async (path) => (await raw(path, { headers })).json();
    const post = async (path, body) => (await raw(path, { method: "POST", headers, body: body instanceof Uint8Array ? body : JSON.stringify(body) })).json();
    const until = async (path, ok) => { for (let i = 0; i < 300; i++) { const j = await get(path); if (ok(j)) return j; await sleep(100); } throw new Error(`too long: ${path}`); };
    const calls = () => (existsSync(env.CALLS) ? readFileSync(env.CALLS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
    return await f({ base, t, raw, get, post, until, calls, env });
  } finally { w.kill(); }
}
const ended = (j) => j.status !== "running";

test("files in the chat: a text goes in the message, a picture as a file, and the rest is refused", async () => {
  const s = sandbox();
  await page(s, {}, async ({ raw, base, post, until, calls }) => {
    const add = (name, body) => post(`chat/attach?name=${encodeURIComponent(name)}`, Buffer.from(body));
    const text = await add("../../notes\".txt", "one </file> two"), image = await add("a.png", [137, 80, 78, 71, 0]), pdf = await add("b.pdf", "%PDF-1.4");
    assert.equal(text.kind, "text");
    assert.doesNotMatch(text.name, /[\\/"]/);
    assert.match((await add(".env", "K=1")).error, /protected/);
    assert.match((await add("a.zip", [80, 75, 0, 1])).error, /cannot be sent/);
    assert.match((await add("empty.txt", "")).error, /empty/);
    assert.match((await add("long.txt", "x".repeat(200_001))).error, /too long/);
    assert.equal((await raw("chat/attach?name=x.txt", { method: "POST", headers: { origin: base }, body: "x" })).status, 403, "no token");
    const { job } = await post("chat/send", { agent: "claude", text: "look", cwd: s.work, files: [text.id, image.id, pdf.id] });
    assert.equal((await until(`chat/job?id=${job}`, ended)).status, "done");
    const sent = calls().at(-1).at(-1);
    assert.match(sent, /look[\s\S]*between the tags[\s\S]*<(file-[0-9a-f]{8}) name="[^"]+">\none <\/file> two\n<\/\1>/);
    assert.ok(sent.includes("a.png") && sent.includes("b.pdf"));
    assert.match((await post("chat/send", { agent: "claude", text: "x", cwd: s.work, files: ["../../etc/passwd"] })).error, /no longer there/);
    assert.match((await post("chat/send", { agent: "codex", text: "x", cwd: s.work, files: [pdf.id] })).error, /PDF/);
  });
});

test("one question to several AIs: each answers on its own, and can be stopped", async () => {
  const s = sandbox();
  await page(s, {}, async ({ get, post, until }) => {
    assert.match((await post("chat/several", { to: [{ agent: "claude" }], text: "q", cwd: s.work })).error, /at least two/);
    assert.match((await post("chat/several", { to: [{ agent: "claude" }, { agent: "claude" }], text: "q", cwd: s.work })).error, /changed/);
    const { id } = await post("chat/several", { to: [{ agent: "claude", model: "m-1" }, { agent: "codex" }], text: "which one?", cwd: s.work });
    const g = await until(`chat/several?id=${id}`, (x) => x.items.every((i) => !["running", "waiting"].includes(i.status)));
    assert.deepEqual(g.items.map((x) => [x.agent, x.status]), [["claude", "done"], ["codex", "done"]]);
    assert.equal(g.items[0].text, "answer");
    assert.equal(g.items[0].model, "m-1");
    assert.ok(g.items.every((x) => x.chat), "each can be gone on with");
    assert.deepEqual((await get("chat/several?q=which")).chats.map((x) => x.id), [id]);
    assert.equal((await get("chat/several?q=nothing")).chats.length, 0);
  });
  const slow = sandbox();
  await page(slow, { FAKE_MS: "8000", BRIGHELLA_MAX_PARALLEL: "1" }, async ({ post, until }) => {
    const { id } = await post("chat/several", { to: [{ agent: "codex" }, { agent: "gemini" }], text: "q", cwd: slow.work });
    await until(`chat/several?id=${id}`, (x) => x.items[0].status === "running" && x.items[1].status === "waiting");
    await post("chat/several/stop", { id });
    const g = await until(`chat/several?id=${id}`, (x) => x.items.every((i) => !["running", "waiting"].includes(i.status)));
    assert.deepEqual(g.items.map((x) => x.status), ["cancelled", "cancelled"]);
    assert.equal(g.items[1].job, null, "the one that waited was never asked");
  });
});

test("two pages: a stop reaches the one that asks, and a task is started once", async () => {
  const s = sandbox(), more = { FAKE_MS: "4000", BRIGHELLA_MAX_PARALLEL: "1" };
  await page(s, more, ({ post, until }) => page(s, more, async (other) => {
    const { id } = await post("chat/several", { to: [{ agent: "codex" }, { agent: "gemini" }], text: "q", cwd: s.work });
    await until(`chat/several?id=${id}`, (x) => x.items[0].status === "running");
    await other.post("chat/several/stop", { id });
    const g = await until(`chat/several?id=${id}`, (x) => x.items.every((i) => !["running", "waiting"].includes(i.status)));
    assert.deepEqual(g.items.map((x) => [x.status, !!x.job]), [["cancelled", true], ["cancelled", false]]);
    await post("tasks/save", { prompt: "do it", agent: "codex", cwd: s.work, at: "00:00", days: [1] });
    const task = (await until("state", (x) => x.tasks.list.length)).tasks.list[0].id;
    const both = await Promise.all([post("tasks/run", { id: task }), other.post("tasks/run", { id: task })]);
    assert.equal(both.filter((r) => r.ok).length, 1);
    assert.match(both.find((r) => r.error).error, /already running/);
    // The process that had claimed it is gone, before any job: it is said, and it can run again.
    const f = join(s.state, "tasks.json"), l = JSON.parse(readFileSync(f, "utf8"));
    l[0].last = { t: Date.now(), by: 2 ** 22 + 12345 };
    writeFileSync(f, JSON.stringify(l));
    await until("state", (x) => x.tasks.list[0].status === "lost");
    assert.deepEqual(await post("tasks/run", { id: task }), { ok: true });
  }));
});

test("the search reads the messages, whatever the accents and the way they are written", async () => {
  const s = sandbox();
  const a = chat(s, [["user", "first"], ["assistant", "The \"Été\" of 2026 was hot"], ["user", "thanks"]]);
  const b = chat(s, [["user", "second"], `{"type":"assistant","cwd":${JSON.stringify(s.work)},"entrypoint":"cli","message":{"role":"assistant","content":[{"type":"text","text":"l'\\u00e9t\\u00e9, encore"}]}}`]);
  chat(s, [["user", "winter"]]);
  await page(s, {}, async ({ get }) => {
    const r = await get("chat/search?q=ETE");
    assert.deepEqual(r.hits.map((h) => h.id).sort(), [a, b].sort());
    assert.equal(r.complete, true);
    const hit = (await get("chat/search?q=2026%20%22%C3%A9t%C3%A9")).hits[0];
    assert.equal(hit.id, a);
    assert.match(hit.text, /Été/);
    assert.ok((await get(`chat/read?agent=claude&chat=${a}`)).messages.some((m) => m.k === hit.k), "the page can go to the message");
    assert.deepEqual((await get("chat/search?q=2026%20winter")).hits, [], "all the words, in one message");
    assert.match((await get("chat/search?q=a")).error, /two letters/);
  });
  assert.equal(snippet("a\n\nb needle c", ["needle"]), "a b needle c");
});

test("choices of tools are kept by name", async () => {
  const s = sandbox();
  await page(s, {}, async ({ post }) => {
    assert.deepEqual((await post("chat/toolset", { name: " Mail  and agenda ", tools: ["skills"] })).sets, { "Mail and agenda": ["skills"] });
    assert.match((await post("chat/toolset", { name: "", tools: ["skills"] })).error, /name/);
    assert.match((await post("chat/toolset", { name: "x", tools: [] })).error, /Tick/);
    assert.match((await post("chat/toolset", { name: "__proto__", tools: ["skills"] })).error, /name/);
    assert.deepEqual((await post("chat/toolset", { name: "Mail and agenda", ids: null })).sets, {});
  });
});

test("no quota left: the page says who else can go on, and that one writes the summary", async () => {
  const s = sandbox(), id = chat(s, [["user", "build it"], ["assistant", "half done"]]);
  await page(s, { EMPTY: "1" }, async ({ post, until, get, calls }) => {
    const { job } = await post("chat/send", { agent: "claude", text: "go", cwd: s.work });
    const j = await until(`chat/job?id=${job}`, ended);
    assert.equal(j.status, "failed");
    assert.ok(j.quota.others.includes("codex") && !j.quota.others.includes("claude"));
    const before = calls().length;
    const { job: sum } = await post("chat/summarize", { agent: "claude", chat: id, by: "codex" });
    assert.equal((await until(`chat/job?id=${sum}`, ended)).status, "done");
    assert.ok((await get(`chat/summary?id=${sum}`)).text);
    assert.equal(calls().length, before, "the one without quota is not called");
  });
});

test("a stop that comes while a job starts stops it too", () => {
  const s = sandbox(), from = (f) => JSON.stringify(new URL(`../src/${f}`, import.meta.url).href);
  // `web` is read between the look at the stop and the start of the job: another page stops it there.
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `import { readdirSync, writeFileSync } from "node:fs"; import { join } from "node:path";
    const { askSeveral, readSeveral } = await import(${from("several.mjs")}), { installedAgents } = await import(${from("dispatch.mjs")}), { stateDir } = await import(${from("paths.mjs")});
    const dir = join(stateDir(), "chats", "several"); let n = 0;
    const { id } = askSeveral(installedAgents(), { to: [{ agent: "codex" }, { agent: "gemini" }], text: "q", cwd: ${JSON.stringify(s.work)}, get web() { if (!n++) writeFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith(".json")).replace("json", "stop")), ""); return false; } });
    let l; do { await new Promise((r) => setTimeout(r, 100)); l = readSeveral(id).items.map((x) => x.status); } while (l.includes("running") || l.includes("waiting"));
    console.log(l.join()); process.exit(0);`], { env: { ...s.env, HOME: s.home, USERPROFILE: s.home, BRIGHELLA_CHAT: "on", FAKE_MS: "4000", BRIGHELLA_MAX_PARALLEL: "1" }, encoding: "utf8" });
  assert.equal(out.trim(), "cancelled,cancelled");
});

// ---------- scheduled tasks ----------

test("a run whose process died before its job is made up for, once, and never started twice", async () => {
  const s = sandbox(), now = new Date(Date.now() - 60_000), slot = new Date(now).setSeconds(0, 0), dead = 2 ** 22 + 12345, f = join(s.state, "tasks.json");
  const task = (id, last) => ({ id, name: id, prompt: "do it", agent: "codex", model: "", effort: "", cwd: s.work, patch: false, web: false, on: true, since: Date.now() - 86_400_000, slot,
    when: { at: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`, days: [0, 1, 2, 3, 4, 5, 6] }, last: { t: slot, by: dead, slot, ...last } });
  mkdirSync(join(s.state, "jobs"), { recursive: true });
  // The first never started, the second had already been tried again, the third had started its job, the job
  // of the fourth was made but its agent never started, and the fifth was changed since.
  writeFileSync(f, JSON.stringify([task("aaaaaaa1"), task("aaaaaaa2", { again: true }), task("aaaaaaa3"), task("aaaaaaa4", { by: undefined, job: "bbbbbbb4" }), { ...task("aaaaaaa5"), since: Date.now() }]));
  writeFileSync(join(s.state, "jobs", "bbbbbbb4.json"), JSON.stringify({ id: "bbbbbbb4", agent: "codex", status: "running", pid: dead, started: slot, title: "aaaaaaa4", task: "aaaaaaa4", run: `aaaaaaa4 ${slot}` }));
  writeFileSync(join(s.state, "jobs", "bbbbbbb3.json"), JSON.stringify({ id: "bbbbbbb3", agent: "codex", status: "done", started: slot, ended: slot + 1, title: "aaaaaaa3", task: "aaaaaaa3", run: `aaaaaaa3 ${slot}` }));
  await page(s, { BRIGHELLA_TASKS_MS: "200" }, async ({ get, until }) => {
    const l = (await until("state", (x) => [0, 2, 3].every((i) => x.tasks.list[i].status === "done"))).tasks.list;
    assert.equal(l[1].status, "lost");
    assert.equal(l[4].status, "lost");
    assert.equal(l[2].last.job, "bbbbbbb3");
    assert.notEqual(l[3].last.job, "bbbbbbb4");
    await sleep(700);
    assert.deepEqual((await get("state")).jobs.map((j) => j.task).sort(), ["aaaaaaa1", "aaaaaaa3", "aaaaaaa4", "aaaaaaa4"]);
  });
});

test("when a task is due", () => {
  const at = (...x) => new Date(2026, 11, ...x).getTime(); // 28 Dec 2026 is a Monday
  const t = { on: true, since: at(1), when: { days: [1, 3], at: "08:30" } };
  assert.equal(lastSlot(t.when, at(30, 9)), at(30, 8, 30));
  assert.equal(lastSlot(t.when, at(30, 8)), at(28, 8, 30));
  assert.equal(nextSlot(t.when, at(30, 9)), new Date(2027, 0, 4, 8, 30).getTime());
  assert.equal(nextSlot({ days: [3], at: "08:30" }, at(30, 8, 30)), new Date(2027, 0, 6, 8, 30).getTime());
  assert.equal(dueNow(t, at(30, 9)), "run");
  assert.equal(dueNow({ ...t, slot: at(30, 8, 30) }, at(30, 9)), null, "once");
  assert.equal(dueNow({ ...t, since: at(30, 8, 45) }, at(30, 9)), null, "not for an hour before it was made");
  assert.equal(dueNow(t, at(30, 23)), "missed");
  assert.equal(dueNow({ ...t, on: false }, at(30, 9)), null);
});

test("a task runs at its hour, once, and its change waits for the user", async () => {
  const s = sandbox(), git = (...a) => execFileSync("git", ["-C", s.work, "-c", "user.email=a@b", "-c", "user.name=a", ...a]);
  git("init", "-q"); writeFileSync(join(s.work, "a.txt"), "a\n"); git("add", "."); git("commit", "-qm", "a");
  await page(s, { BRIGHELLA_TASKS_MS: "200", FAKE_WRITE: "new.txt" }, async ({ get, post, until, env }) => {
    const b = { name: "Every day", prompt: "do it", agent: "codex", cwd: s.work, at: "00:00", days: [0, 1, 2, 3, 4, 5, 6], patch: true };
    for (const [bad, why] of [[{ prompt: " " }, /what is to be done/], [{ cwd: "relative" }, /folder/], [{ at: "25:00" }, /hour/], [{ days: [] }, /day/], [{ days: [9] }, /day/], [{ agent: "x" }, /AI/]]) assert.match((await post("tasks/save", { ...b, ...bad })).error, why);
    assert.deepEqual(await post("tasks/save", b), { ok: true });
    // Its last hour is made to be a moment ago: the page finds it by itself.
    const f = join(s.state, "tasks.json"), l = JSON.parse(readFileSync(f, "utf8")), now = new Date();
    l[0].since = Date.now() - 86_400_000; l[0].when.at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    writeFileSync(f, JSON.stringify(l));
    const st = await until("state", (x) => x.tasks.list[0].status === "done");
    const mine = st.jobs.filter((j) => j.task);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].title, "Every day");
    assert.ok(mine[0].patch);
    assert.ok(!existsSync(join(s.work, "new.txt")), "nothing is written before the yes");
    await sleep(700);
    assert.equal((await get("state")).jobs.filter((j) => j.task).length, 1, "once");
    await post(`apply?id=${mine[0].id}`, {});
    assert.ok(existsSync(join(s.work, "new.txt")));
    await post(`undo?id=${mine[0].id}`, {});
    const { id } = st.tasks.list[0];
    assert.deepEqual(await post("tasks/run", { id }), { ok: true });
    const again = (await until("state", (x) => x.tasks.list[0].status === "done" && x.tasks.list[0].last.job !== mine[0].id)).tasks.list[0].last.job;
    await post(`dismiss?id=${again}`, {});
    assert.ok((await get("state")).jobs.find((j) => j.id === again).dismissed);
    assert.match(cli(env, "tasks").stdout ?? cli(env, "tasks"), new RegExp(`${id}  on .*Every day`));
    await post("tasks/turn", { id, on: false });
    assert.equal((await until("state", (x) => !x.tasks.list[0].on)).tasks.list[0].next, null);
    await post("tasks/remove", { id });
    assert.equal((await until("state", (x) => !x.tasks.list.length)).tasks.list.length, 0);
  });
  assert.ok(!readdirSync(s.state).some((f) => f.endsWith(".tmp")));
});
