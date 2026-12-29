// Where each CLI keeps its conversations, and how to read them. Read only: nothing here writes in
// the user's folders. These formats are the CLIs' own and may change: what is not recognised is
// left out, never guessed.
//
// One entry per agent:
//   entries()      the conversations, cheaply: [{ id, file, at, size }]
//   about(e)       { title (given by the CLI), asked (the first message), cwd, model, effort, program (started by a program), child (a subagent's) }
//   messages(line) the messages of one line of the file, or all(e) when it is not a line-based file
//   isOpen(id, e)  true, false, or null when it cannot be told
//   resume(id)     the command that continues it in the CLI
//   risk(e)        what the user has to accept before the page writes in it, or null
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pidAlive } from "./lock.mjs";
import { claudeHome } from "./paths.mjs";
import { grokHome } from "./agents/grok.mjs";

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
export const isId = (s) => typeof s === "string" && new RegExp(`^${ID.source}$`).test(s);
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const names = (d) => { try { return readdirSync(d); } catch { return []; } };
const oneLine = (t, n = 120) => { const s = String(t ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}...` : s; };
const time = (x) => { const t = typeof x === "number" ? x : Date.parse(x); return Number.isFinite(t) ? t : null; };
function entry(id, file, more) {
  try { const s = statSync(file); return s.isFile() ? { id, file, at: s.mtimeMs, size: s.size, ...more } : null; } catch { return null; }
}

// ---------- files of one JSON object per line, up to hundreds of megabytes ----------

const PIECE = 256 * 1024, LONGEST = 16 * 1024 * 1024; // a longer line (a picture, most often) is skipped

// The lines before `end`, last first: f(line, offset) returns true to stop. Returns the offset of the
// last line given, or 0 when the start was reached. skipped(): a line was too long.
export function linesBack(file, end, f, { max = 64 * 1024 * 1024, skipped } = {}) {
  const fd = openSync(file, "r");
  try {
    let pos = Math.min(end ?? Infinity, fstatSync(fd).size), rest = Buffer.alloc(0), skipping = false, last = pos;
    const start = pos;
    const floor = Math.max(0, pos - max);
    while (pos > 0) {
      const from = Math.max(0, pos - PIECE), b = Buffer.alloc(pos - from);
      readSync(fd, b, 0, b.length, from);
      let buf = rest.length ? Buffer.concat([b, rest]) : b, stop = buf.length;
      pos = from;
      for (let i = buf.lastIndexOf(10, stop - 1); ; i = stop > 0 ? buf.lastIndexOf(10, stop - 1) : -1) {
        if (i < 0 && pos > 0) break;
        const line = buf.subarray(i + 1, stop);
        if (skipping) skipping = false;
        else if (line.length) { last = pos + i + 1; if (f(line.toString("utf8"), last)) return last; }
        stop = Math.max(i, 0);
        if (i <= 0) { if (i < 0 || pos === 0) return 0; break; }
      }
      rest = Buffer.from(buf.subarray(0, stop));
      if (rest.length > LONGEST) { rest = Buffer.alloc(0); if (!skipping) skipped?.(); skipping = true; }
      // Inside one line longer than all that was allowed: on to its start, or the next call would begin here again.
      if (pos <= floor && last < start) return last;
    }
    return 0;
  } finally { closeSync(fd); }
}

// Every line from the start: f(line, offset) returns true to stop.
export function linesForward(file, f, { max = Infinity, skipped } = {}) {
  const fd = openSync(file, "r");
  try {
    let pos = 0, at = 0, rest = Buffer.alloc(0), skipping = false;
    const b = Buffer.alloc(PIECE);
    for (;;) {
      const n = pos < max ? readSync(fd, b, 0, PIECE, pos) : 0;
      if (!n) { if (rest.length && !skipping) f(rest.toString("utf8"), at); return; }
      pos += n;
      const buf = rest.length ? Buffer.concat([rest, b.subarray(0, n)]) : Buffer.from(b.subarray(0, n));
      let from = 0;
      for (let i; (i = buf.indexOf(10, from)) >= 0; from = i + 1) {
        if (skipping) skipping = false;
        else if (i > from && f(buf.subarray(from, i).toString("utf8"), at + from)) return;
      }
      at += from;
      rest = Buffer.from(buf.subarray(from));
      if (rest.length > LONGEST) { at += rest.length; rest = Buffer.alloc(0); if (!skipping) skipped?.(); skipping = true; }
    }
  } finally { closeSync(fd); }
}
const HEAD = 256 * 1024;
const head = (file, f) => linesForward(file, f, { max: HEAD });
const tail = (file, f) => linesBack(file, undefined, f, { max: HEAD });

// ---------- is a conversation open in a window? ----------

// Whether a live process holds this file. null: this system does not say.
export function held(file) {
  if (!existsSync(file)) return false;
  if (process.platform === "darwin") {
    const r = spawnSync("/usr/sbin/lsof", ["-t", "--", file], { encoding: "utf8", timeout: 5_000 });
    return r.error || r.signal ? null : r.stdout.trim() ? true : r.stderr.trim() ? null : false;
  }
  if (process.platform === "linux") {
    let seen = false;
    for (const p of names("/proc")) if (/^\d+$/.test(p)) for (const n of names(`/proc/${p}/fd`)) { seen = true; try { if (readlinkSync(`/proc/${p}/fd/${n}`) === file) return true; } catch { /* closed */ } }
    return seen ? false : null;
  }
  return null;
}

// ---------- the agents ----------

const TARGETS = ["file_path", "path", "notebook_path", "AbsolutePath", "TargetFile", "Path", "command", "cmd", "CommandLine", "pattern", "query", "Query", "url", "Url", "description"];
const tool = (name, input, t) => {
  const i = typeof input === "string" ? json(input) ?? { command: input } : input || {}, target = Array.isArray(i.command) ? i.command.join(" ") : TARGETS.map((k) => i[k]).find((v) => typeof v === "string" && v);
  return { role: "tool", text: oneLine(`${name || "tool"}${target ? ` ${target}` : ""}`, 200), t };
};
const textOf = (content, types = ["text", "input_text", "output_text"]) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => types.includes(c?.type) && typeof c.text === "string").map((c) => c.text).join("\n\n") : "");
const say = (role, text, t, model) => { const s = String(text || "").trim(); return s ? [{ role, text: s, t, ...(model ? { model } : {}) }] : []; };

// What Claude Code adds around the user's words.
function claudeWords(text) {
  const cmd = text.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (cmd) return `${cmd[1].trim()} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim() || ""}`.trim();
  const sh = text.match(/^<bash-input>([\s\S]*?)<\/bash-input>/);
  if (sh) return `! ${sh[1].trim()}`;
  if (/^\s*<(task-notification|local-command-\w+|bash-std\w+)>/.test(text)) return "";
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}
// Claude Code opens a conversation from the folder its file is filed under.
const claudeFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

const claude = {
  entries() {
    const root = join(claudeHome(), "projects"), out = new Map();
    for (const d of names(root)) for (const f of names(join(root, d))) {
      const id = f.endsWith(".jsonl") && f.slice(0, -6);
      if (!isId(id)) continue;
      const e = entry(id, join(root, d, f), { dir: d });
      if (e && !(out.get(id)?.at > e.at)) out.set(id, e);
    }
    return [...out.values()];
  },
  about(e) {
    let title = null, asked = null, model = null, program = false, cwd = null, other = null;
    const place = (x) => { if (!x.cwd) return; if (claudeFolder(x.cwd) === e.dir) cwd = x.cwd; else other ||= x.cwd; };
    tail(e.file, (l) => {
      const x = json(l);
      if (!x) return;
      if (x.type === "custom-title") title = { own: x.customTitle };
      else if (x.type === "ai-title") title ||= { ai: x.aiTitle };
      else if (x.type === "assistant" && !model && x.message?.model && !x.message.model.startsWith("<")) model = x.message.model;
      place(x);
      return !!(title?.own && model && cwd);
    });
    head(e.file, (l) => {
      const x = json(l);
      if (!x) return;
      place(x);
      if (x.entrypoint === "sdk-cli") program = true;
      asked ||= this.messages(l).find((m) => m.role === "user")?.text;
      return !!(asked && cwd);
    });
    return { title: title?.own || title?.ai, asked, cwd: cwd || other, model, program };
  },
  messages(line) {
    if (!/"type":"(user|assistant|attachment)"/.test(line)) return [];
    const x = json(line), t = time(x?.timestamp), c = x?.message?.content;
    if (!x || x.isSidechain || x.isMeta) return [];
    if (x.type === "attachment") return x.attachment?.type === "queued_command" && x.attachment.commandMode === "prompt" ? say("user", claudeWords(textOf(x.attachment.prompt)), t) : [];
    if (x.isCompactSummary) return say("note", "Claude Code summarised the conversation here.", t);
    if (x.type === "user") return say("user", claudeWords(textOf(c)), t);
    if (x.type !== "assistant" || !Array.isArray(c)) return [];
    return c.flatMap((p) => (p.type === "text" ? say("assistant", p.text, t, x.message.model) : p.type === "tool_use" ? [tool(p.name, p.input, t)] : []));
  },
  isOpen(id) {
    const d = join(claudeHome(), "sessions");
    if (!existsSync(d)) return null;
    return names(d).some((f) => { const s = f.endsWith(".json") && json(read(join(d, f))); return !!s && s.sessionId === id && pidAlive(s.pid); });
  },
  resume: (id) => ["claude", "--resume", id],
};

const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
const codexNames = () => { const out = new Map(); for (const l of read(join(codexHome(), "session_index.jsonl")).split("\n")) { const x = json(l); if (x?.id && x.thread_name) out.set(x.id, x.thread_name); } return out; };
// What Codex sends itself as the user.
const CODEX_ADDED = /^\s*(<(environment_context|user_instructions|permissions|turn_aborted|skill|subagent_notification|user_shell_command|collaboration_mode|INSTRUCTIONS)\b|# AGENTS\.md instructions)/;
// The plain name of a set of rights, or undefined when it is none of the three.
function sandboxOf(p) {
  if (p?.type === "disabled") return "danger-full-access";
  const list = p?.type === "managed" && p.file_system?.type === "restricted" && p.file_system.entries;
  if (!Array.isArray(list) || !list.some((x) => x.access === "read" && x.path?.value?.kind === "root")) return undefined;
  return list.some((x) => x.access === "write") ? "workspace-write" : "read-only";
}
const codex = {
  entries() {
    const root = join(codexHome(), "sessions"), out = [];
    for (const y of names(root)) for (const m of names(join(root, y))) for (const d of names(join(root, y, m))) for (const f of names(join(root, y, m, d))) {
      const id = f.endsWith(".jsonl") && f.slice(-42, -6), e = isId(id) && entry(id, join(root, y, m, d, f));
      if (e) out.push(e);
    }
    return out;
  },
  about(e) {
    let cwd = null, asked = null, program = false, child = false;
    head(e.file, (l) => {
      const x = json(l);
      if (x?.type === "session_meta") { const p = x.payload || {}; cwd = p.cwd; program = p.originator === "codex_exec" || p.source === "exec"; child = !!p.source?.subagent; }
      asked ||= this.messages(l).find((m) => m.role === "user")?.text;
      return !!(cwd && asked);
    });
    const s = this.settings(e, HEAD);
    return { title: codexNames().get(e.id), asked, cwd, program, child, model: s?.model, effort: s?.effort };
  },
  // The settings the conversation has now: { sandbox, approvalPolicy, approvalsReviewer, model, effort,
  // profile }. Written at each turn, and when they are changed between two turns.
  settings(e, max) {
    let out = null;
    linesBack(e.file, undefined, (l) => {
      if (!l.includes('"turn_context"') && !l.includes('"thread_settings_applied"')) return false;
      const x = json(l), c = x?.payload;
      if (x?.type === "turn_context") out = { sandbox: c.sandbox_policy?.type, approvalPolicy: c.approval_policy, approvalsReviewer: c.approvals_reviewer, model: c.model, effort: c.effort, profile: c.active_permission_profile?.id };
      else if (x?.type === "event_msg" && c?.type === "thread_settings_applied" && c.thread_settings) {
        const t = c.thread_settings;
        out = { sandbox: sandboxOf(t.permission_profile), approvalPolicy: t.approval_policy, approvalsReviewer: t.approvals_reviewer, model: t.model, effort: t.reasoning_effort, profile: t.active_permission_profile?.id };
      }
      return !!out;
    }, { max: max || Infinity });
    return out;
  },
  messages(line) {
    if (!line.includes('"response_item"')) return [];
    const x = json(line), p = x?.payload, t = time(x?.timestamp);
    if (x?.type !== "response_item" || !p) return [];
    if (p.type === "message" && p.role === "user") return say("user", (Array.isArray(p.content) ? p.content : []).filter((c) => c?.type === "input_text" && !CODEX_ADDED.test(c.text)).map((c) => c.text).join("\n\n"), t);
    if (p.type === "message" && p.role === "assistant") return say("assistant", textOf(p.content), t);
    if (["function_call", "custom_tool_call", "local_shell_call"].includes(p.type)) return [tool(p.name || "shell", p.arguments ?? p.input ?? p.action, t)];
    return [];
  },
  // Codex refuses a second writer by itself, before any model call: not knowing is safe.
  isOpen: (id) => held(join(codexHome(), "thread-writer-locks", `${id}.lock`)) ?? false,
  resume: (id) => ["codex", "resume", id],
};

const agyHome = () => join(homedir(), ".gemini", "antigravity-cli");
const agyFolders = () => { const out = new Map(); for (const l of read(join(agyHome(), "history.jsonl")).split("\n")) { const x = json(l); if (x?.conversationId) out.set(x.conversationId, x.workspace); } return out; };
const gemini = {
  entries() {
    const root = join(agyHome(), "brain");
    return names(root).filter(isId).map((id) => entry(id, join(root, id, ".system_generated", "logs", "transcript.jsonl"))).filter(Boolean);
  },
  about(e) {
    let asked = null, model = null;
    head(e.file, (l) => !!(asked ||= this.messages(l).find((m) => m.role === "user")?.text));
    tail(e.file, (l) => !!(model = json(l)?.model));
    const own = agyFolders();
    return { asked, cwd: own.get(e.id) || null, model, program: !own.has(e.id) };
  },
  messages(line) {
    const x = json(line), t = time(x?.created_at);
    if (x?.type === "USER_INPUT") { const c = String(x.content || ""); return say("user", c.match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/)?.[1] ?? c, t); }
    if (x?.type === "PLANNER_RESPONSE") return [...say("assistant", x.content, t, x.model), ...(Array.isArray(x.tool_calls) ? x.tool_calls.map((c) => tool(c.name, c.args || c.parameters, t)) : [])];
    return [];
  },
  isOpen(id) { const d = join(agyHome(), "presence"); return existsSync(d) ? held(join(d, `${id}.lock`)) : null; },
  resume: (id) => ["agy", "--conversation", id],
};

const vibeHome = () => process.env.VIBE_HOME_USER || join(homedir(), ".vibe");
// Where the user's Vibe keeps its sessions.
export function vibeSessions() {
  const own = read(join(vibeHome(), "config.toml")).match(/^\s*save_dir\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/m)?.[1];
  const dir = own && (own[0] === "'" ? own.slice(1, -1) : json(own));
  return dir ? dir.replace(/^~(?=[\\/]|$)/, homedir()) : join(vibeHome(), "logs", "session");
}
const mistral = {
  entries() {
    const root = join(vibeSessions(), "unified");
    return names(root).filter(isId).map((id) => entry(id, join(root, id, "CURRENT"))).filter(Boolean);
  },
  about(e) {
    const x = json(read(join(e.file, "..", "listing-summary.json")))?.entry, s = x?.session || {}, m = json(read(join(e.file, "..", "meta.json"))) || {};
    return { title: s.title || m.title, asked: s.preview, cwd: x?.metadata?.cwd || m.environment?.working_directory || m.origin_directory, child: !!(s.parentSessionId || m.parent_session_id) };
  },
  // A saved state per turn, made of pieces.
  all(e) {
    const dir = join(e.file, ".."), g = json(read(e.file))?.generation;
    if (!/^\d+$/.test(g || "")) return null;
    const at = join(dir, "generations", g), c = json(read(join(at, "checkpoint.json"))), chunks = json(read(join(at, "manifest.json")))?.checkpoint?.chunks;
    if (!c || !Array.isArray(chunks)) return null;
    const list = chunks.flatMap((n) => (/^[0-9a-f]{64}$/.test(n) ? json(read(join(dir, "chunks", `${n}.json`))) || [] : [])).concat(c.context?.messages || []);
    return list.flatMap((x, i) => {
      const m = x?.message;
      if (!m || (x.source && x.source !== "history") || !["user", "assistant"].includes(m.role)) return [];
      const calls = m.role === "assistant" && Array.isArray(m.content) ? m.content.filter((p) => p?.type === "tool_call").map((p) => tool(p.name, p.arguments?.value ?? p.arguments, null)) : [];
      return [...say(m.role, textOf(m.content), null), ...calls].map((y) => ({ ...y, k: i }));
    });
  },
  isOpen(id) {
    const d = join(vibeSessions(), "active");
    return names(d).some((f) => { const s = f.endsWith(".lock.json") && json(read(join(d, f))); return !!s && s.session_id === id && pidAlive(s.process_id); });
  },
  resume: (id) => ["vibe", "--resume", id],
};

export const userCopilot = () => process.env.COPILOT_HOME || join(homedir(), ".copilot");
const copilot = {
  entries() {
    const root = join(userCopilot(), "session-state");
    return names(root).filter(isId).map((id) => entry(id, join(root, id, "events.jsonl"))).filter(Boolean);
  },
  about(e) {
    const y = read(join(e.file, "..", "workspace.yaml")), v = (k) => { const s = y.match(new RegExp(`^${k}:[ \\t]*(.+)$`, "m"))?.[1].trim(); return s && (s[0] === '"' ? json(s) : s[0] === "'" ? s.slice(1, -1).replace(/''/g, "'") : s); };
    let asked = null, model = null;
    if (!v("name")) head(e.file, (l) => !!(asked ||= this.messages(l).find((m) => m.role === "user")?.text));
    tail(e.file, (l) => !!(model = this.messages(l).find((m) => m.model)?.model));
    return { title: v("name"), asked, cwd: v("cwd"), model };
  },
  messages(line) {
    if (!/"(user|assistant)\.message"/.test(line)) return [];
    const x = json(line), d = x?.data || {}, t = time(x?.timestamp);
    if (x?.type === "user.message") return d.source && d.source !== "user" ? [] : say("user", d.content, t);
    if (x?.type !== "assistant.message" || d.parentToolCallId) return [];
    return [...say("assistant", d.content, t, d.model), ...(d.toolRequests || []).map((r) => tool(r.name, r.arguments, t))];
  },
  isOpen(id) { return names(join(userCopilot(), "session-state", id)).some((f) => { const pid = f.match(/^inuse\.(\d+)\.lock$/)?.[1]; return !!pid && pidAlive(Number(pid)); }); },
  resume: (id) => ["copilot", `--resume=${id}`],
};

// A Grok conversation keeps the name of the sandbox it was made with, and Grok refuses to open it
// with another: those of the page stay in Brighella's folder, with its sandbox. Those of the user go
// on with their own, so without Brighella's: the user agrees to it first (risk).
const userGrok = () => process.env.GROK_HOME || join(homedir(), ".grok");
const grok = {
  entries() {
    return [[userGrok(), false], [grokHome(), true]].flatMap(([home, ours]) => names(join(home, "sessions")).flatMap((d) => names(join(home, "sessions", d)).filter(isId).map((id) => entry(id, join(home, "sessions", d, id, "chat_history.jsonl"), { ours })))).filter(Boolean);
  },
  about(e) {
    const s = json(read(join(e.file, "..", "summary.json"))) || {};
    let asked = null;
    if (!s.session_summary) head(e.file, (l) => !!(asked ||= this.messages(l).find((m) => m.role === "user")?.text));
    return { title: s.session_summary, asked, cwd: s.info?.cwd, model: s.current_model_id, effort: s.reasoning_effort, program: e.ours, child: s.session_kind === "subagent" };
  },
  messages(line) {
    const x = json(line);
    if (x?.type === "user") return say("user", textOf(x.content).match(/<user_query>\n?([\s\S]*?)\n?<\/user_query>/)?.[1], null);
    if (x?.type !== "assistant") return [];
    return [...say("assistant", textOf(x.content), null), ...(x.tool_calls || []).map((c) => tool(c.function?.name || c.name, c.function?.arguments ?? c.arguments, null))];
  },
  isOpen: (id, e) => (e?.ours ? false : null), // nothing else opens Brighella's own; Grok does not show which of the others are open
  risk: (e) => (e.ours ? null : "Grok only goes on with a conversation in the sandbox it was started with, not in Brighella's. If you accept, your own Grok settings and hooks apply here, and the limits (no shell, no edit unless you allow it, protected files) are kept by Grok's rules only: the system no longer stops it if they fail."),
  resume: (id, e) => (e?.ours ? null : ["grok", "--resume", id]),
};

export const SOURCES = { claude, codex, gemini, mistral, grok, copilot };
