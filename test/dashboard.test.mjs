// The watch page that opens by itself: once, never where it must not, one page for everybody.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { sandbox, server, cli, sleep, special, alive, BIN } from "./helpers.mjs";
import { whyNot } from "../src/dashboard.mjs";

// A machine with a screen, and a browser that writes down the addresses it is given.
function withBrowser() {
  const s = sandbox(), seen = join(s.root, "browser.log");
  for (const k of ["CI", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "BRIGHELLA_OPEN_DASHBOARD"]) delete s.env[k];
  s.env.DISPLAY = ":1";
  s.env.BRIGHELLA_BROWSER = special(s, "browser", `fs.appendFileSync(${JSON.stringify(seen)}, a[0] + "\\n");`);
  s.opened = () => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : []);
  s.page = () => { try { return JSON.parse(readFileSync(join(s.state, "watch.json"), "utf8")); } catch { return null; } };
  s.end = () => { const p = s.page(); if (p) try { process.kill(p.pid); } catch { /* gone */ } };
  return s;
}
const until = async (f, ms = 15_000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if (await f()) return true; return false; };
const ask = async (s, env = {}, tool = "ask_codex", args = { prompt: "hi" }) => {
  const srv = server("ask_codex", { ...s.env, ...env });
  try { return await srv.call(tool, tool === "list_jobs" ? args : { cwd: s.work, ...args }); } finally { srv.kill(); }
};

test("the first call that starts an agent opens the page, and no later one does", async () => {
  const s = withBrowser();
  try {
    await ask(s, {}, "list_jobs", {});
    await ask(s, {}, "ask_codex", { prompt: "hi", preview: true });
    assert.equal(existsSync(join(s.state, "dashboard-opened")), false, "looking or previewing does not count");
    // Two conversations at the same moment.
    const [a, b] = await Promise.all([ask(s), ask(s)]);
    assert.ok(!a.isError && !b.isError, a.text);
    assert.ok(await until(() => s.opened().length));
    await ask(s);
    await sleep(1000);
    assert.equal(s.opened().length, 1);
    // It outlives the conversation that opened it, and only this user can read its address.
    const p = s.page();
    const url = `http://127.0.0.1:${p.port}/?t=${p.token}`, first = s.opened()[0];
    assert.ok(first.startsWith(`http://127.0.0.1:${p.port}/?once=`) && !first.includes(p.token), "other accounts can read a command line");
    const r = await fetch(first);
    assert.equal(r.url, url);
    assert.match(await r.text(), /<title>Brighella watch/);
    assert.equal((await fetch(first)).status, 403, "it works once");
    assert.equal((await (await fetch(`http://127.0.0.1:${p.port}/api/state?t=${p.token}`)).json()).opens.auto, true);
    if (process.platform !== "win32") assert.equal(statSync(join(s.state, "watch.json")).mode & 0o777, 0o600);
  } finally { s.end(); }
});

test("never opened: setting, CI, remote session, agent called by another", async () => {
  for (const env of [{ BRIGHELLA_OPEN_DASHBOARD: "never" }, { CI: "true" }, { SSH_CONNECTION: "1 2 3 4" }]) {
    const s = withBrowser();
    assert.ok(!(await ask(s, env)).isError);
    await sleep(300);
    assert.equal(existsSync(join(s.state, "dashboard-opened")), false, "and the one time is not used up");
  }
  const on = { env: {}, platform: "darwin", nested: 0 };
  assert.equal(whyNot(on), null);
  assert.match(whyNot({ ...on, nested: 1 }), /called by Brighella/);
  assert.match(whyNot({ ...on, platform: "linux" }), /no display/);
  assert.equal(whyNot({ ...on, platform: "linux", opener: "/usr/bin/xdg-open", env: { WAYLAND_DISPLAY: "wayland-0" } }), null);
  assert.match(whyNot({ ...on, platform: "linux", opener: null, env: { DISPLAY: ":0" } }), /xdg-open/);
  const s = withBrowser();
  assert.match((await ask(s, { CI: "1" }, "list_jobs", { open_page: true })).text, /not opened: this is a CI machine/);
});

test("on request, one page for everybody: a tab that is open is not opened twice at each session", async () => {
  const s = withBrowser();
  try {
    assert.match((await ask(s, {}, "list_jobs", { open_page: true })).text, /Opening the page/);
    assert.ok(await until(() => s.opened().length === 1 && s.page()), "the tab can open just before the page is written down");
    const p = s.page();
    // By hand: the same page again.
    const out = cli(s.env, "watch");
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /already running/);
    assert.ok(await until(() => s.opened().length === 2));
    assert.equal(new Set(s.opened().map((x) => new URL(x).port)).size, 1);
    await ask(s, {}, "list_jobs", { open_page: true });
    assert.ok(await until(() => s.opened().length === 3), "asked for: opened even just after a tab");
    // "always", while a tab shows it.
    const api = (path, o = {}) => fetch(`http://127.0.0.1:${p.port}/api/${path}`, { ...o, headers: { "x-brighella-token": p.token, origin: `http://127.0.0.1:${p.port}` } });
    assert.deepEqual((await (await api("state")).json()).opens, { auto: false, when: "once" }, "asked for: it does not say that it came by itself");
    assert.equal((await api("opens", { method: "POST", body: JSON.stringify({ when: "sometimes" }) })).status, 400);
    assert.equal((await (await api("opens", { method: "POST", body: JSON.stringify({ when: "always" }) })).json()).when, "always");
    assert.match(cli(s.env, "config", "get", "open_dashboard").stdout, /always/);
    await ask(s);
    await sleep(1500);
    assert.equal(s.opened().length, 3);
    assert.equal(s.page().pid, p.pid);
  } finally { s.end(); }
});

test("the page that opened by itself stops when nobody looks at it; one started by hand stays", async () => {
  const s = withBrowser();
  s.env.BRIGHELLA_WATCH_CHECK_MS = "100";
  await ask(s, {}, "list_jobs", { open_page: true });
  assert.ok(await until(() => s.page()));
  const p = s.page(), url = `http://127.0.0.1:${p.port}/?t=${p.token}`;
  for (let i = 0; i < 15; i++) { assert.equal((await fetch(url)).status, 200); await sleep(100); }
  assert.ok(await until(() => !alive(p.pid)), "it stopped");
  assert.equal(s.page(), null, "its address is gone too");
  const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env: s.env, stdio: "ignore" });
  try { assert.ok(await until(() => s.page())); await sleep(1500); assert.ok(alive(w.pid)); } finally { w.kill(); }
});

test("sessions that begin together share one page, and a page apart leaves it its place", async () => {
  const s = withBrowser();
  s.env.BRIGHELLA_OPEN_DASHBOARD = "always";
  try {
    await Promise.all([ask(s), ask(s), ask(s)]);
    assert.ok(await until(() => s.page()));
    await sleep(2500);
    assert.equal(s.opened().length, 1);
    const { pid } = s.page();
    const w = spawn(process.execPath, [BIN, "watch", "--no-open"], { env: s.env, stdio: ["ignore", "pipe", "ignore"] });
    try { await new Promise((r) => w.stdout.once("data", r)); assert.equal(s.page().pid, pid); } finally { w.kill(); }
  } finally { s.end(); }
});

test("a relative state folder means the same folder for the page", async () => {
  const s = withBrowser();
  const srv = spawn(process.execPath, [BIN, "serve", "--expose", "ask_codex"], { cwd: s.root, env: { ...s.env, BRIGHELLA_STATE_DIR: "state" }, stdio: ["pipe", "ignore", "inherit"] });
  try {
    srv.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_jobs", arguments: { open_page: true } } })}\n`);
    assert.ok(await until(() => s.page()));
    assert.equal(existsSync(join(s.state, "state")), false);
  } finally { srv.kill(); s.end(); }
});

test("a copy for an agent never holds the page's address", async () => {
  const s = withBrowser(), state = join(s.work, "state");
  mkdirSync(state);
  writeFileSync(join(state, "watch.json"), '{"token":"secret"}');
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: s.work }).status, 0);
  const r = await ask(s, { BRIGHELLA_STATE_DIR: state, BRIGHELLA_OPEN_DASHBOARD: "never" }, "ask_codex", { prompt: "hi", patch: true });
  assert.ok(!r.isError, r.text);
  assert.equal(spawnSync("git", ["log", "--all", "--name-only", "--format="], { cwd: s.work, encoding: "utf8" }).stdout.trim(), "", "nor the repository");
});

test("agents are refused the file that holds the page's address", async () => {
  const s = withBrowser(), log = join(s.root, "args.json");
  const env = { BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CLAUDE_BIN: special(s, "claude", `if (a.includes("-p")) fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(a)); real();`) };
  const srv = server("ask_claude", { ...s.env, ...env });
  try { await srv.call("ask_claude", { prompt: "hi", cwd: s.work }); } finally { srv.kill(); }
  assert.match(readFileSync(log, "utf8"), /Read\([^)]*watch\.json\)/);
});
