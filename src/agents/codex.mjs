// Adapter: Codex CLI as the called agent (`codex exec --json`).
import { spawnSyncBin } from "../proc.mjs";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { readFileSync, readdirSync } from "node:fs";

const capsCache = new Map();

// Last words of a text, on one line, for progress notifications.
const snippet = (t, n = 160) => { const s = String(t).replace(/\s+/g, " ").trim(); return s.length > n ? `...${s.slice(-n)}` : s; };

// TOML inline value for -c overrides (JSON strings are valid TOML basic strings).
const toml = (v) => (typeof v === "string" ? JSON.stringify(v)
  : `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}=${toml(x)}`).join(", ")}}`);

// Brighella's deny_paths -> Codex permission-profile filesystem entries.
// "~/x/**" and "/x/**" become the folder itself (a denied folder covers its subtree);
// relative patterns ("**/.env", "*.pem") apply under the project roots.
// strict (strict_read): deny the whole disk, then allow the system minimum and the project
// (read, or write for write calls); deny_paths patterns sit in the same project table.
export function codexFilesystem(denyPaths, { strict = false, write = false } = {}) {
  const fs = {}, project = {};
  if (strict) { fs[":root"] = "deny"; fs[":minimal"] = "read"; project["."] = write ? "write" : "read"; }
  for (const raw of denyPaths || []) {
    const p = raw.trim();
    if (!p) continue;
    if (p.startsWith("~/") || isAbsolute(p)) fs[p.replace(/[\\/]\*\*$/, "") || p] = "deny";
    else project[p.startsWith("**/") ? p : `**/${p}`] = "deny";
  }
  if (Object.keys(project).length) fs[":project_roots"] = project;
  return fs;
}
const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");

// Codex's own list of models, for this account. The light and strong models of each generation end
// in -luna and -astra: the newest of the listed ones, or null when the list says nothing.
export function pickModel(models, level) {
  const re = level === "quick" ? /^gpt-([\d.]+)-luna$/ : /^gpt-([\d.]+)-astra$/;
  const num = (slug) => slug.match(re)[1].split(".").map(Number);
  return (Array.isArray(models) ? models : []).filter((m) => m?.visibility === "list" && re.test(m.slug || "")).map((m) => m.slug)
    .sort((a, b) => { const x = num(a), y = num(b); return (y[0] - x[0]) || ((y[1] || 0) - (x[1] || 0)); })[0] || null;
}

// The session file says which model answered; the event stream does not.
export function sessionModel(id) {
  const root = join(codexHome(), "sessions");
  const down = (d) => { try { return readdirSync(d).sort().reverse(); } catch { return []; } };
  for (const y of down(root)) for (const m of down(join(root, y))) for (const d of down(join(root, y, m))) {
    const f = down(join(root, y, m, d)).find((x) => x.endsWith(`${id}.jsonl`));
    if (!f) continue;
    let last = null;
    for (const line of readFileSync(join(root, y, m, d, f), "utf8").split("\n")) {
      if (!line.includes('"turn_context"')) continue;
      try { const ev = JSON.parse(line); if (ev.type === "turn_context") last = ev.payload; } catch { /* half a line */ }
    }
    return last;
  }
  return null;
}

const PROFILE = "brighella";
const profileArgs = (write, denyPaths, strict = false) => {
  const fs = codexFilesystem(denyPaths, { strict, write });
  return [
    "-c", `default_permissions="${PROFILE}"`,
    "-c", `permissions.${PROFILE}.extends="${write ? ":workspace" : ":read-only"}"`,
    ...(Object.keys(fs).length ? ["-c", `permissions.${PROFILE}.filesystem=${toml(fs)}`] : []),
  ];
};

export default {
  id: "codex",
  label: "Codex",
  tool: "ask_codex",
  binName: "codex",
  resumeKeepsWrite: true,
  profileOnResume: true, // checked live with 0.180, on conversations started with every right
  binSetting: "codex_bin",
  envBin: "BRIGHELLA_CODEX_BIN",
  // Enforced through a Codex permission profile when the installed Codex supports them (0.180+).
  enforcesDenyPaths: (caps) => !!caps.permissionProfiles,
  usesOutFile: true,

  description:
    "Hand a task or a question to Codex (OpenAI, uses your ChatGPT plan) and get its final answer. " +
    "Sandbox: read-only by default; write=true lets it edit files inside cwd only; its shell commands never get network; " +
    "built-in web search only with web_search=true. Sensitive paths (keys, .env, ~/.ssh...) are denied by the sandbox (Codex 0.180 or newer); other files outside cwd stay readable unless strict_read is on. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Codex session (a session started with write=true needs write=true again). " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high", "xhigh"] },
    model: { type: "string" },
    subagents: { type: "boolean", description: "Let Codex start its own sub-agents (more quota). Default from settings." },
  },

  images: "option",
  readsAnywhere: true,

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["exec", "--help"], { encoding: "utf8", timeout: 20_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (flag) => new RegExp(`(^|\\s)${flag.replace(/[-]/g, "\\-")}([\\s,=<]|$)`, "m").test(help);
    const caps = {
      ok: r.status === 0,
      effort: has("--effort"),
      webSearch: has("--web-search"),
      subagents: has("--subagents") && has("--no-subagents"),
      skipGitCheck: has("--skip-git-repo-check"),
      outFile: has("-o") || has("--output-last-message"),
      resume: /\bresume\b/.test(help),
      // Permission profiles are not in --help: probe them with a command that loads the config
      // and calls no model.
      permissionProfiles: spawnSyncBin(bin, ["mcp", "list", ...profileArgs(false, ["~/.brighella-probe", "**/.env"])],
        { encoding: "utf8", timeout: 20_000 }).status === 0,
      archive: /archive a saved session/i.test(spawnSyncBin(bin, ["archive", "--help"], { encoding: "utf8", timeout: 20_000 }).stdout || ""),
    };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    const common = [];
    for (const f of o.images || []) common.push("-i", f); // before another option: -i takes every value that follows
    if (caps.effort) common.push("--effort", o.effort);
    if (caps.webSearch) common.push("--web-search", o.webSearch ? "live" : "disabled");
    if (caps.skipGitCheck) common.push("--skip-git-repo-check");
    common.push("--json");
    if (caps.outFile) common.push("-o", o.outFile);
    if (o.model) common.push("-m", o.model);
    if (o.chat?.tools) common.push("-c", `mcp_servers.brighella_tools.url=${JSON.stringify(o.chat.tools.url)}`, "-c", 'mcp_servers.brighella_tools.bearer_token_env_var="BRIGHELLA_TOOLS_TOKEN"', "-c", 'mcp_servers.brighella_tools.default_tools_approval_mode="approve"', "-c", "mcp_servers.brighella_tools.tool_timeout_sec=900");
    // With profiles: reads of deny_paths are refused by the sandbox, network stays off, writes
    // only in cwd for write calls. Without (older Codex): the plain -s sandbox modes.
    const sandbox = caps.permissionProfiles
      ? profileArgs(o.write, o.denyPaths, o.strictRead)
      : ["-s", o.write ? "workspace-write" : "read-only", "-c", "sandbox_workspace_write.network_access=false"];
    if (o.sessionId) return ["exec", "resume", o.sessionId, ...(caps.permissionProfiles ? sandbox
      // resume has no -s on these versions: the same limits as settings.
      : ["-c", `sandbox_mode="${o.write ? "workspace-write" : "read-only"}"`, "-c", "sandbox_workspace_write.network_access=false"]), ...common, o.prompt];
    return ["exec", "-C", o.cwd, ...sandbox,
      ...(caps.subagents ? [o.subagents ? "--subagents" : "--no-subagents"] : []),
      ...common, o.prompt];
  },

  env: (o) => (o.chat?.tools ? { BRIGHELLA_TOOLS_TOKEN: o.chat.tools.token } : {}),

  levelModel(level) {
    try { return pickModel(JSON.parse(readFileSync(join(codexHome(), "models_cache.json"), "utf8")).models, level); } catch { return null; }
  },

  // An archived session leaves the user's session list, and must be unarchived to be continued.
  // True when it was archived: only then is it archived again after the call, never a session the
  // user keeps in their list.
  beforeResume(bin, id, caps) {
    let archived = false;
    try { archived = readdirSync(join(codexHome(), "archived_sessions")).some((f) => f.endsWith(`${id}.jsonl`)); } catch { /* none */ }
    if (!archived || !caps.archive) return false;
    return spawnSyncBin(bin, ["unarchive", id], { stdio: "ignore", timeout: 20_000 }).status === 0;
  },
  archive(bin, id, caps) { if (caps.archive) spawnSyncBin(bin, ["archive", id], { stdio: "ignore", timeout: 20_000 }); },
  async models() { return JSON.parse(readFileSync(join(codexHome(), "models_cache.json"), "utf8")).models.filter((m) => m.visibility === "list").map((m) => m.slug); },
  // Gives a conversation the settings it had: s { sandbox, approvalPolicy, approvalsReviewer, model,
  // effort }. Through Codex's own server, which writes them down without asking a model.
  restoreSettings(bin, id, s, spawnBin) {
    return new Promise((resolve, reject) => {
      const c = spawnBin(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
      const end = (e) => { clearTimeout(timer); if (e) { c.kill(); reject(e); } else c.stdin.end(); };
      const timer = setTimeout(() => end(new Error("Codex did not answer")), 30_000);
      const ask = (m) => c.stdin.write(`${JSON.stringify(m)}\n`);
      let text = "", ok = false;
      c.on("error", end);
      c.stdin.on("error", () => {});
      c.on("close", () => { clearTimeout(timer); if (ok) resolve(); else reject(new Error("Codex stopped before the end")); });
      c.stdout.setEncoding("utf8");
      c.stdout.on("data", (d) => {
        const lines = (text += d).split("\n");
        text = lines.pop();
        for (const l of lines) {
          let m;
          try { m = JSON.parse(l); } catch { continue; }
          if (m.id === 1 && m.result) {
            ask({ method: "initialized" });
            ask({ id: 2, method: "thread/resume", params: { threadId: id, excludeTurns: true, sandbox: s.sandbox, ...(s.approvalPolicy ? { approvalPolicy: s.approvalPolicy } : {}),
              ...(s.approvalsReviewer ? { approvalsReviewer: s.approvalsReviewer } : {}), ...(s.model ? { model: s.model } : {}), ...(s.effort ? { config: { model_reasoning_effort: s.effort } } : {}) } });
          } else if (m.id === 2 && m.result) { ok = true; end(); }
          else if (m.error && (m.id === 1 || m.id === 2)) end(new Error(m.error.message || "refused by Codex"));
        }
      });
      ask({ id: 1, method: "initialize", params: { clientInfo: { name: "brighella", version: "1" }, capabilities: { experimentalApi: true } } });
    });
  },
  openArgs(o, caps) { return ["resume", o.sessionId, ...(caps.permissionProfiles ? profileArgs(o.write, o.denyPaths, o.strictRead) : ["-s", o.write ? "workspace-write" : "read-only"])]; },

  afterRun(st) {
    try { const c = st.sessionId && sessionModel(st.sessionId); if (c?.model) { st.model = c.model; st.effort = c.effort; } } catch { /* shown as asked */ }
  },

  // st: { sessionId, final, usage, error } ; returns a progress message or null.
  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    const id = ev.thread_id || ev.session_id || ev.conversation_id;
    if (id && !st.sessionId) st.sessionId = id;
    if (ev.usage) st.usage = ev.usage;
    if (ev.type === "turn.completed") st.error = null; // an error Codex recovered from
    if (ev.type === "error" || ev.type === "turn.failed") st.error = ev.message || ev.error?.message || st.error;
    const item = ev.item;
    if (item && ev.type === "item.completed" && (item.type === "agent_message" || item.item_type === "assistant_message") && item.text) {
      st.final = item.text;
      return `Codex: ${snippet(item.text)}`;
    }
    if (item && ev.type === "item.completed" && item.type === "reasoning" && item.text) return `Codex is thinking: ${snippet(item.text)}`;
    if (item && ev.type === "item.started") {
      if (item.type === "command_execution" && item.command) return `running: ${String(item.command).slice(0, 120)}`;
      if (item.type === "web_search") return "searching the web";
    }
    if (item && ev.type === "item.completed" && item.type === "file_change" && Array.isArray(item.changes))
      return `edited: ${item.changes.map((c) => c.path).join(", ").slice(0, 200)}`;
    return null;
  },

  finalText(st, outFile) {
    try { const t = readFileSync(outFile, "utf8").trim(); if (t) return t; } catch { /* no file */ }
    return st.final || "";
  },

  usageText(st) {
    const u = st.usage;
    if (!u) return "";
    const parts = [];
    if (u.input_tokens !== undefined) parts.push(`${u.input_tokens} in`);
    if (u.cached_input_tokens) parts.push(`${u.cached_input_tokens} cached`);
    if (u.output_tokens !== undefined) parts.push(`${u.output_tokens} out`);
    return parts.length ? `tokens: ${parts.join(", ")}` : "";
  },
};
