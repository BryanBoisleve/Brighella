// `brighella watch`: a local page with every job (all conversations): steps, answers, diffs, ranking
// and usage, with buttons to stop, replay, apply and undo. Served on 127.0.0.1 only, behind a
// random token, with a Host check against DNS rebinding and an Origin check for the buttons.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listJobs, requestCancel, outFileOf } from "./run.mjs";
import { computeStats } from "./stats.mjs";
import { VERSION, jobsDir } from "./paths.mjs";
import { readEvents, readRequest } from "./events.mjs";
import { applyJob, dismissJob, readJob, readPatch, patchOf } from "./apply.mjs";
import { replay } from "./replay.mjs";
import { installedAgents, launch } from "./dispatch.mjs";
import { canResume, readState, nextStep } from "./relay.mjs";
import { addTask, benchHistory, benchSummary, blocked, latestResults, listTasks, planBench, removeTask, runBench, KINDS } from "./bench.mjs";
import * as chats from "./chats.mjs";
import * as gateway from "./gateway.mjs";
import * as several from "./several.mjs";
import * as tasks from "./tasks.mjs";
import { keep as keepFile, MOST_BYTES, prune as pruneFiles } from "./attach.mjs";
import { searchChats } from "./search.mjs";
import { rate, readRatings } from "./ratings.mjs";
import { decide, getMemory, projectOf, setMemory, waitingFor } from "./memory.mjs";
import { computeDigest } from "./digest.mjs";
import { UserError } from "./errors.mjs";
import { openBrowser } from "./dashboard.mjs";
import { effective, setSetting } from "./config.mjs";
import { fileURLToPath } from "node:url";

const PAGE = fileURLToPath(new URL("./page.html", import.meta.url)), CHAT = fileURLToPath(new URL("./page-chat.js", import.meta.url));

// The page counts whole days, and whole months above 90 days, the current one included: the bars of
// its charts then add up to its totals.
export function pageDays(n, now = new Date()) {
  const from = n > 90 ? new Date(now.getFullYear(), now.getMonth() - Math.round(n / 30.4) + 1, 1) : new Date(now.getFullYear(), now.getMonth(), now.getDate() - n + 1);
  return (now - from) / 86_400_000;
}

// The JSON body of a button's request.
async function readBody(req, most = 300_000) {
  let text = "";
  req.setEncoding("utf8");
  let size = 0;
  for await (const d of req) if ((size += d.length) <= most) text += d; // read to the end, so that the answer gets through
  if (size > most) throw new UserError("this text is too long");
  if (!text) return {};
  let b;
  try { b = JSON.parse(text); } catch { throw new UserError("bad request"); }
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}
let turn = Promise.resolve(); // one file at a time, whatever the number of pages: each is held in memory
async function readBytes(req) {
  const all = [];
  let size = 0;
  for await (const d of req) if ((size += d.length) <= MOST_BYTES) all.push(d);
  if (size > MOST_BYTES) throw new UserError("This file is larger than 100 MB.");
  return Buffer.concat(all);
}
const words = (x) => (typeof x === "string" ? x : undefined);

const VIEWED_MS = 90_000; // a tab in the background asks once a minute

// auto: the page opened by itself.
export function startWatch({ port = 0, open = true, host = "127.0.0.1", auto = false } = {}) {
  const token = randomBytes(16).toString("hex");
  const tokenBuf = Buffer.from(token);
  const okToken = (t) => {
    if (typeof t !== "string") return false;
    const b = Buffer.from(t);
    return b.length === tokenBuf.length && timingSafeEqual(b, tokenBuf);
  };
  let addr = null, asked = 0; // asked: when a tab last asked for something

  // For the browser: other accounts of the machine can read the command line that opens it, so it
  // gets an address that works once, for a minute, and leads to the real one.
  const links = new Map(), viewed = () => Date.now() - asked < VIEWED_MS;
  const link = () => {
    for (const [k, until] of links) if (until < Date.now()) links.delete(k);
    const k = randomBytes(16).toString("hex");
    links.set(k, Date.now() + 60_000);
    asked = Date.now(); // a tab is on its way
    return `http://127.0.0.1:${addr.port}/?once=${k}`;
  };

  // The page asks every second and a half: what costs time is worked out less often.
  const kept = new Map();
  const cached = (key, ms, f) => {
    const now = Date.now();
    if (!(kept.get(key)?.until > now)) kept.set(key, { until: now + ms, value: f() });
    return kept.get(key).value;
  };
  const adapters = () => cached("agents", 15_000, installedAgents);
  // The projects of recent jobs: the only folders whose memory the page can open.
  const projects = () => cached("projects", 30_000, () => {
    const out = new Map();
    for (const cwd of new Set(listJobs({ limit: 200 }).map((j) => j.cwd).filter(Boolean))) { try { const p = projectOf(cwd); out.set(p.key, p.dir); } catch { /* gone */ } if (out.size >= 30) break; }
    return [...out].map(([key, dir]) => ({ key, dir }));
  });
  const projectDir = (key) => projects().find((p) => p.key === key)?.dir || (() => { throw new UserError("unknown project"); })();
  const tasksState = () => cached("tasks", 3_000, () => { try { return { list: tasks.listTasks() }; } catch (e) { return { list: [], error: `Your scheduled tasks cannot be read: ${e.message}` }; } });
  const memoryOf = (key) => { const dir = projectDir(key); return { key, dir, text: getMemory(dir).text, waiting: waitingFor(dir) }; };
  const benchState = () => cached("bench", 5_000, () => {
    const { tasks, problems } = listTasks();
    return { tasks: tasks.map((t) => ({ name: t.name, kind: t.kind, mode: t.mode, prompt: t.prompt.slice(0, 300), test: t.test, expect: t.expect, blocked: blocked(t) })), problems, summary: benchSummary(), history: benchHistory(), results: latestResults().map(({ task, agent, pass, job }) => ({ task, agent, pass, job })) };
  });
  const benchOpts = (b) => ({ names: Array.isArray(b.names) ? b.names.map(String) : [], agents: Array.isArray(b.agents) ? b.agents.map(String) : [], level: words(b.level) });
  // Cut texts say so.
  const upTo = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[${text.length - max} more characters are not shown here]` : text);

  const srv = createServer(async (req, res) => {
    let u;
    try { u = new URL(req.url, "http://x"); } catch { res.writeHead(400); return res.end(); }
    const nonce = randomBytes(16).toString("base64");
    const send = (code, type, body) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      res.end(body);
    };
    const json = (code, body) => send(code, "application/json", JSON.stringify(body));
    const hosts = [`127.0.0.1:${addr?.port}`, `localhost:${addr?.port}`];
    if (!hosts.includes(req.headers.host)) return send(403, "text/plain", "forbidden host");
    const get = req.method === "GET", post = req.method === "POST";
    const once = get && u.pathname === "/" && u.searchParams.get("once");
    if (once) {
      const until = links.get(once);
      links.delete(once);
      if (!(until > Date.now())) return send(403, "text/plain", "This address works only once. Open the page again with `brighella watch`, or /brighella:watch in Claude Code.");
      res.writeHead(302, { location: `/?t=${token}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      return res.end();
    }
    if (u.pathname === "/mcp") return gateway.serveMcp(req, res, (r) => readBody(r, 5_000_000)); // the agents, with a key of their own
    // An action needs the token in a header, which another site cannot send, and our own origin.
    if (post && (!okToken(req.headers["x-brighella-token"]) || !hosts.some((h) => req.headers.origin === `http://${h}`))) return send(403, "text/plain", "forbidden");
    if (!post && !okToken(req.headers["x-brighella-token"] ?? u.searchParams.get("t"))) return send(403, "text/plain", "missing or wrong token: open the URL printed by `brighella watch`");
    if (get && u.pathname === "/api/alive") return json(200, { brighella: VERSION, viewed: viewed() });
    if (get && u.pathname === "/api/link") return json(200, { url: u.searchParams.get("unless") && viewed() ? null : link() });
    asked = Date.now();
    const id = u.searchParams.get("id") || "";
    if (id && !/^[0-9a-f]{8}$/.test(id)) return send(400, "text/plain", "bad id");
    try {
      if (get && u.pathname === "/") return send(200, "text/html; charset=utf-8", readFileSync(PAGE, "utf8").replace("__CHAT__", () => readFileSync(CHAT, "utf8")).replaceAll("__NONCE__", nonce).replace("__TOKEN__", token).replace("__VERSION__", VERSION));
      if (get && u.pathname === "/api/state") {
        const days = Math.min(Math.max(Number(u.searchParams.get("days")) || 7, 1), 365);
        const ratings = cached("ratings", 5_000, readRatings);
        return json(200, { now: Date.now(), agents: adapters().map((x) => ({ id: x.id, label: x.label })), kinds: KINDS, opens: { auto, when: effective(null).values.open_dashboard },
          jobs: listJobs({ limit: 200, all: true }).map(({ review, footer, ...j }) => ({ ...j, rating: ratings.get(j.id)?.rating, patch: !!patchOf({ review }), resumable: j.kind === "relay" && canResume(j) && existsSync(join(jobsDir(), `${j.id}.relay.json`)) })),
          stats: cached(`stats ${days}`, 5_000, () => computeStats(pageDays(days))), digest: cached(`digest ${days}`, 15_000, () => computeDigest(days)), bench: benchState(), projects: projects(), tasks: tasksState() });
      }
      if (get && u.pathname === "/api/answer") {
        let text = "";
        try { text = readFileSync(outFileOf(id), "utf8"); } catch { return send(404, "text/plain", "no answer on disk"); }
        return send(200, "text/plain; charset=utf-8", upTo(text, 500_000));
      }
      if (get && u.pathname === "/api/job") {
        const m = readJob(id), r = readRequest(id);
        const events = [{ id, agent: null }, ...(m.children || []).map((c) => { try { return { id: c, agent: readJob(c).agent }; } catch { return { id: c, agent: "?" }; } })]
          .flatMap((x) => readEvents(x.id).map((e) => ({ ...e, who: x.agent }))).sort((a, b) => a.t - b.t).slice(-2000);
        return json(200, { events, footer: m.footer || "", error: m.error || "", request: r && { tool: r.tool, expect: r.args.expect, prompt: String(r.args.prompt || JSON.stringify(r.args.tasks, null, 2) || "").slice(0, 100_000) } });
      }
      if (get && u.pathname === "/api/patch") return send(200, "text/plain; charset=utf-8", upTo(readPatch(id), 1_000_000));
      if (post && u.pathname === "/api/cancel") return json(200, { ok: true, result: requestCancel(id) });
      if (post && u.pathname === "/api/apply") return json(200, { ok: true, result: await applyJob(id) });
      if (post && u.pathname === "/api/undo") return json(200, { ok: true, result: await applyJob(id, { undo: true }) });
      if (post && u.pathname === "/api/dismiss") { dismissJob(id); return json(200, { ok: true }); }
      if (post && u.pathname === "/api/replay") {
        const agent = u.searchParams.get("agent") || undefined, level = u.searchParams.get("level") || undefined;
        return json(200, { ok: true, ...replay(adapters(), id, { agent, level, preview: u.searchParams.get("preview") === "1" }) });
      }
      if (get && u.pathname === "/api/relay") {
        const s = readState(id);
        if (!s) throw new UserError(`Relay ${id} has nothing to go on with.`);
        return json(200, { next: nextStep(s), plan: s.done.at(-1)?.text || "" });
      }
      if (get && u.pathname.startsWith("/api/chat/")) {
        const q = (k) => u.searchParams.get(k) ?? undefined, num = (k) => (/^\d+$/.test(q(k) || "") ? Number(q(k)) : undefined);
        if (u.pathname === "/api/chat/agents") {
          const setting = effective(null).values.chat;
          return json(200, { setting, agents: setting === "on" ? await cached("chat agents", 300_000, () => chats.choices(adapters())) : [], folders: projects().map((p) => p.dir) });
        }
        chats.allowed();
        if (u.pathname === "/api/chat/several") return json(200, id ? several.readSeveral(id) : several.listSeveral({ q: q("q"), limit: Math.min(num("n") || 60, 500) }));
        if (u.pathname === "/api/chat/search") return json(200, await searchChats(adapters().map((x) => x.id), q("q"), { on: (stop) => res.on("close", stop) }));
        if (u.pathname === "/api/chat/list") return json(200, chats.list(q("agent"), { all: q("all") === "1", q: q("q"), limit: Math.min(num("n") || 60, 500) }));
        if (u.pathname === "/api/chat/read") return json(200, chats.read(q("agent"), q("chat"), { before: num("before"), have: q("have"), wasOpen: q("open") === "1" }));
        if (u.pathname === "/api/chat/tools") return json(200, { ...await gateway.catalog(adapters(), { again: q("again") === "1" }), sets: chats.toolsets() });
        if (u.pathname === "/api/chat/summary") return json(200, { text: chats.summaryOf(id) });
        if (u.pathname === "/api/chat/job") { const m = readJob(id); return json(200, { quota: m.quota ? chats.outOf(adapters(), m.agent) : null, asks: gateway.asksOf(id), status: chats.settling(m.agent, m.sessionId, id) ? "running" : m.status, chat: m.sessionId || null, error: m.error || "", footer: m.footer || "", model: m.model, effort: m.effort, mode: m.mode, started: m.started, steps: readEvents(id).slice(-40).map((e) => e.text) }); }
      }
      if (get && u.pathname === "/api/memory") return json(200, memoryOf(u.searchParams.get("project") || ""));
      if (get && u.pathname === "/api/tasks/choices") return json(200, { agents: await cached("chat agents", 300_000, () => chats.choices(adapters())), folders: projects().map((p) => p.dir) });
      if (post && u.pathname === "/api/chat/attach") { chats.allowed(); const mine = turn.then(async () => keepFile(u.searchParams.get("name"), await readBytes(req))); turn = mine.catch(() => {}); return json(200, await mine); }
      if (post) {
        const b = await readBody(req);
        const changed = (...keys) => keys.forEach((k) => kept.delete(k));
        if (u.pathname === "/api/opens") {
          setSetting("open_dashboard", words(b.when) ?? "");
          return json(200, { ok: true, when: effective(null).values.open_dashboard });
        }
        if (u.pathname === "/api/chat/allow") {
          if (effective(null).values.chat === "off") chats.allowed(); // off is said in the settings, and changed there
          setSetting("chat", "on");
          return json(200, { ok: true });
        }
        if (u.pathname.startsWith("/api/tasks/")) {
          const t = words(b.id);
          if (u.pathname === "/api/tasks/save") tasks.saveTask(b);
          else if (u.pathname === "/api/tasks/turn") tasks.turnTask(t, b.on === true);
          else if (u.pathname === "/api/tasks/remove") tasks.removeTask(t);
          else if (u.pathname === "/api/tasks/run") tasks.runTask(adapters(), t);
          else return send(404, "text/plain", "not found");
          changed("tasks");
          return json(200, { ok: true });
        }
        if (u.pathname.startsWith("/api/chat/")) {
          const c = { by: words(b.by), files: Array.isArray(b.files) ? b.files.map(String).slice(0, 20) : [], agent: words(b.agent), id: words(b.chat), to: words(b.to), text: words(b.text), model: words(b.model)?.trim(), effort: words(b.effort), cwd: words(b.cwd)?.trim(), write: b.write === true, web: b.web === true, sure: b.sure === true, seen: b.seen, last: b.last, summary: words(b.summary), tools: Array.isArray(b.tools) ? b.tools.map(String).slice(0, 200) : [] };
          if (u.pathname === "/api/chat/several") return json(200, { ok: true, ...several.askSeveral(adapters(), { ...c, to: b.to }) });
          if (u.pathname === "/api/chat/several/stop") { several.stopSeveral(words(b.id)); return json(200, { ok: true }); }
          if (u.pathname === "/api/chat/toolset") return json(200, { sets: chats.keepToolset(b.name, b.ids === null ? null : c.tools) });
          if (u.pathname === "/api/chat/send") return json(200, { ok: true, ...chats.send(adapters(), c) });
          if (u.pathname === "/api/chat/plan") return json(200, chats.plan(adapters(), c));
          if (u.pathname === "/api/chat/reply") { gateway.reply(words(b.job), words(b.ask), words(b.how)); return json(200, { ok: true }); }
          if (u.pathname === "/api/chat/accept") { chats.accept(c.agent, c.id); return json(200, { ok: true }); }
          if (u.pathname === "/api/chat/summarize") return json(200, { ok: true, ...chats.summarize(adapters(), c) });
          if (u.pathname === "/api/chat/transfer") return json(200, { ok: true, ...chats.transfer(adapters(), c) });
        }
        if (u.pathname === "/api/rate") { const result = rate(id, words(b.rating)); kept.clear(); return json(200, { ok: true, result }); }
        if (u.pathname === "/api/resume") return json(200, { ok: true, id: launch(adapters(), "ask_team", { mode: "relay", resume: id, note: words(b.note), plan: words(b.plan), background: true }).job.id });
        if (u.pathname === "/api/bench/add") {
          // No test command from here: a command is written and approved in a terminal.
          const r = addTask({ job: id, name: words(b.name)?.trim() || undefined, kind: words(b.kind) || undefined, expect: Array.isArray(b.expect) && b.expect.length ? b.expect.map(String) : undefined });
          changed("bench");
          return json(200, { ok: true, result: [`Kept as "${r.task.name}".`, ...r.notes].join(" ") });
        }
        if (u.pathname === "/api/bench/remove") { removeTask(words(b.name)); changed("bench"); return json(200, { ok: true }); }
        if (u.pathname === "/api/bench/plan") {
          const p = planBench(adapters(), benchOpts(b));
          return json(200, { tasks: p.tasks.map((t) => t.name), agents: p.agents.map((x) => x.label), calls: p.calls, checks: p.checks, cap: p.cap, over: p.over, skipped: p.skipped });
        }
        if (u.pathname === "/api/bench/run") return json(200, { ok: true, id: runBench(adapters(), benchOpts(b)).id });
        if (u.pathname === "/api/memory") { const dir = projectDir(words(b.project)); if (typeof b.text !== "string") throw new UserError("bad request"); setMemory(dir, b.text); return json(200, memoryOf(b.project)); }
        if (u.pathname === "/api/memory/decide") { const dir = projectDir(words(b.project)); decide(dir, words(b.id), b.accept === true); return json(200, memoryOf(b.project)); }
      }
      return send(404, "text/plain", "not found");
    } catch (e) { return json(400, { ok: false, error: e.message, code: e.code }); }
  });

  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(port, host, () => {
      addr = srv.address();
      gateway.setAddress(`http://127.0.0.1:${addr.port}`);
      chats.repair().catch(() => {});
      pruneFiles();
      const clean = setInterval(pruneFiles, 86_400_000);
      clean.unref();
      const stopTasks = tasks.keepTasks(adapters);
      const url = `http://127.0.0.1:${addr.port}/?t=${token}`;
      if (open) openBrowser(link());
      resolve({ url, port: addr.port, token, asked: () => asked, close: () => { stopTasks(); clearInterval(clean); return new Promise((r) => srv.close(r)); } });
    });
  });
}
