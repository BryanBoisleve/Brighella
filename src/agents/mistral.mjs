// Adapter: Mistral Vibe CLI (`vibe -p`, Mistral models) as the called agent.
//
// Vibe has no OS sandbox: its limits are enforced by the CLI itself. Brighella keeps it off by
// default (setting `enabled`) and starts it with a strict configuration of its own, written for
// each call in a temporary VIBE_HOME. Checked live with Vibe 3.2.9 (npm run test:live):
//   - no shell tool, also from inside run_typescript; no subagent, MCP server or connector;
//   - read-only calls: write_file and edit are refused; web tools only with web_search=true;
//   - outside_workdir = "deny": file tools refuse any path outside cwd, symlinks included;
//   - deny_paths become the denylist of every file tool;
//   - the folder is not trusted: a .vibe/config.toml in the project cannot loosen any of this;
//   - from the user's own Vibe settings only the model, provider and certificate settings are
//     kept; VIBE_* environment variables are dropped.
import { spawnSyncBin } from "../proc.mjs";
import { stateDir } from "../paths.mjs";
import { vibeSessions } from "../chat-sources.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

const capsCache = new Map();
// Sessions outlive the call (session_id), its settings do not.
export const vibeHome = () => process.env.BRIGHELLA_VIBE_HOME || join(stateDir(), "vibe-home");
const userVibeHome = () => process.env.VIBE_HOME_USER || join(homedir(), ".vibe");

const SHELLS = ["bash", "git_bash", "powershell"];
// Every shell tool of Vibe (with their _output/_stdin/_sessions/_log_file helpers).
const SHELL_TOOLS = ["re:^(bash|git_bash|powershell)(_|$)"];
const FILE_TOOLS = ["read_file", "write_file", "edit"];
const WRITE_TOOLS = ["write_file", "edit"];
const WEB_TOOLS = ["web_fetch", "web_search"];

// What is kept from the user's config.toml: how to reach which model. Nothing about permissions.
const KEEP_KEYS = /^(active_model|enable_system_trust_store|client_cert|client_key|client_key_passphrase|api_timeout)$/;
const KEEP_TABLES = /^(providers|models)(\.|$)/;
export function keptSettings(userText = "") {
  const top = [], tables = [];
  let table = false, keep = false;
  for (const line of userText.split("\n")) {
    const h = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/);
    if (h) { table = true; keep = KEEP_TABLES.test(h[1]); }
    else if (!table) {
      const k = (line.match(/^\s*([\w."'-]+)\s*=/) || [])[1];
      if (k) keep = KEEP_KEYS.test(k);
    }
    if (keep && line.trim()) (table ? tables : top).push(line);
  }
  return { top, tables };
}

// deny_paths -> patterns Vibe matches against the full path ("*" also crosses folders there).
export function denylist(denyPaths) {
  const out = [];
  for (const raw of denyPaths || []) {
    const p = raw.trim();
    if (!p) continue;
    const abs = p.startsWith("~/") ? join(homedir(), p.slice(2)) : isAbsolute(p) ? p : null;
    if (abs) { const dir = abs.replace(/[\\/]\*\*$/, ""); out.push(dir, join(dir, "*")); }
    else out.push(`*/${p.replace(/^\*\*\//, "")}`);
  }
  return [...new Set(out)];
}

const t = (v) => (Array.isArray(v) ? `[${v.map(t).join(", ")}]` : JSON.stringify(v)); // TOML value
export function vibeConfig(userText, o) {
  const { top, tables } = keptSettings(userText);
  const deny = denylist(o.denyPaths);
  const tool = (name, permission, extra = []) => [`[tools.${name}]`, `permission = ${t(permission)}`, ...extra, ""];
  return [
    "# Written by Brighella for one Mistral call.",
    "enable_telemetry = false",
    'default_approval_policy = "accept-edits"',
    'outside_workdir = "deny"',
    `enable_mcp = ${!!o.chat?.tools}`,
    "enable_connectors = false",
    // Vibe opens a session again only with the settings it was made with: in a conversation shared
    // with the user's Vibe these two stay as Vibe has them, and their tools are off (see build).
    ...(o.chat ? userText.split(/^\s*\[/m)[0].split("\n").filter((l) => /^\s*enable_(subagents|background_processes)\s*=\s*(true|false)\s*(#.*)?$/.test(l)) : ["enable_subagents = false", "enable_background_processes = false"]),
    "bypass_tool_permissions = false",
    "enable_auto_approve = false",
    "enable_auto_update = false",
    "enable_update_checks = false",
    ...top,
    "",
    "[session_logging]",
    `save_dir = ${t(o.chat ? vibeSessions() : join(vibeHome(), "sessions"))}`,
    "",
    ...SHELLS.flatMap((x) => tool(x, "never")),
    ...FILE_TOOLS.flatMap((x) => tool(x, x === "read_file" || o.write ? "always" : "never", [`denylist = ${t(deny)}`])),
    ...WEB_TOOLS.flatMap((x) => tool(x, o.webSearch ? "always" : "never", x === "web_fetch" && !o.webSearch ? ['source = "off"'] : [])),
    ...tables,
    ...(o.chat?.tools ? ["", "[[mcp_servers]]", 'name = "brighella_tools"', 'transport = "streamable-http"', `url = ${t(o.chat.tools.url)}`, `headers = { "Authorization" = ${t(`Bearer ${o.chat.tools.token}`)} }`, "tool_timeout_sec = 900", "",
      ...o.chat.tools.names.flatMap((n) => tool(`brighella_tools_${n}`, "always"))] : []),
    "",
  ].join("\n");
}

function prepareHome(o) {
  const home = join(dirname(o.outDir), "vibe-home"); // in the call's temp folder, removed with it
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(join(vibeHome(), "sessions"), { recursive: true });
  const user = userVibeHome();
  let userText = "";
  try { userText = readFileSync(join(user, "config.toml"), "utf8"); } catch { /* no user config */ }
  writeFileSync(join(home, "config.toml"), vibeConfig(userText, o), { mode: 0o600 });
  // How the user signed in (account or API key), and the key file if there is one.
  for (const f of ["auth_mechanism.json", ".env"]) if (existsSync(join(user, f))) { try { copyFileSync(join(user, f), join(home, f)); } catch { /* best effort */ } }
  return home;
}

export default {
  id: "mistral",
  label: "Mistral",
  tool: "ask_mistral",
  binName: "vibe",
  binSetting: "mistral_bin",
  envBin: "BRIGHELLA_MISTRAL_BIN",
  fallbackBins: () => [join(homedir(), ".local", "bin", process.platform === "win32" ? "vibe.exe" : "vibe")],
  enforcesDenyPaths: () => true,
  weakSandbox: true,
  usesOutFile: false,

  description:
    "Hand a task or a question to Mistral (Mistral Vibe CLI, uses your Mistral account) and get its final answer. " +
    "No OS sandbox: limits are enforced by the Vibe CLI. Read-only by default (no edits, no shell); write=true lets it edit files inside cwd only, " +
    "never run shell commands. Web tools only with web_search=true. Sensitive paths (keys, .env...) are denied. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Mistral session. " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high"] },
    model: { type: "string", description: "Vibe model alias." },
  },

  images: "cwd",

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["--help"], { encoding: "utf8", timeout: 20_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (flag) => new RegExp(`(^|[\\s,])${flag.replace(/-/g, "\\-")}([\\s,=]|$)`, "m").test(help);
    const thinking = has("--thinking");
    const caps = {
      ok: has("--prompt") || has("-p"),
      output: has("--output"),
      sessionId: has("--session-id"),
      resume: has("--resume"),
      maxTurns: has("--max-turns"),
      timeLimit: has("--time-limit"),
      disabledTools: has("--disabled-tools"),
      approvalPolicy: has("--approval-policy"),
      workdir: has("--workdir"),
      outputDir: has("--output-dir"),
      thinking,
      // Only pass a thinking level the help text names, an unknown value would end the run.
      thinkingLevels: thinking ? ["low", "medium", "high"].filter((l) => new RegExp(`\\b${l}\\b`).test(help)) : [],
    };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    // Without --disabled-tools the restrictions above cannot be applied: refuse rather than run unrestricted.
    if (!caps.disabledTools) throw new Error("this Vibe CLI has no --disabled-tools option, so Brighella cannot restrict it. Update Vibe.");
    const args = ["-p", o.prompt];
    if (caps.output) args.push("--output", "streaming");
    if (caps.workdir) args.push("--workdir", o.cwd);
    if (caps.approvalPolicy) args.push("--approval-policy", "accept-edits");
    if (caps.maxTurns && o.maxTurns) args.push("--max-turns", String(o.maxTurns));
    if (caps.timeLimit && o.timeLimitS) args.push("--time-limit", String(Math.max(10, Math.floor(o.timeLimitS))));
    if (caps.disabledTools) {
      const off = [...SHELL_TOOLS, ...(o.write ? [] : WRITE_TOOLS), ...(o.webSearch ? [] : WEB_TOOLS)];
      for (const t of off) args.push("--disabled-tools", t);
    }
    // A shared conversation: nothing but these tools exists, subagents and background jobs included.
    if (o.chat) for (const t of ["read_file", ...(o.write ? WRITE_TOOLS : []), ...(o.webSearch ? WEB_TOOLS : []), ...(o.chat.tools?.names || []).map((n) => `brighella_tools_${n}`)]) args.push("--enabled-tools", t);
    if (caps.outputDir && o.outDir) args.push("--output-dir", o.outDir);
    // Vibe takes these two for a new session only. "medium" is left to the model's own default:
    // some Mistral models refuse that level.
    if (!o.sessionId) {
      if (o.model) args.push("--model", o.model);
      if (o.effort && o.effort !== "medium" && caps.thinkingLevels.includes(o.effort)) args.push("--thinking", o.effort);
    }
    if (o.sessionId && caps.resume) args.push("--resume", o.sessionId);
    else if (caps.sessionId) args.push("--session-id", (o.newSessionId = randomUUID()));
    return args;
  },

  env(o) {
    // VIBE_* variables override the config file: drop the user's (undefined = not passed on).
    const drop = Object.fromEntries(Object.keys(process.env).filter((k) => /^VIBE_/i.test(k)).map((k) => [k, undefined]));
    return { ...drop, VIBE_HOME: prepareHome(o) };
  },

  // Streaming output: one JSON message per line ({role, content, tool_calls, ...}). The exact
  // shape is not documented, so this reads the common fields and ignores the rest.
  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    if (!ev || typeof ev !== "object") return null;
    const id = ev.session_id || ev.sessionId;
    if (id && !st.sessionId) st.sessionId = id;
    if (ev.usage) st.usage = ev.usage;
    if (ev.type === "error" || ev.error) st.error = ev.error?.message || ev.message || String(ev.error || "error");
    const role = ev.role || ev.message?.role;
    const content = ev.content ?? ev.message?.content;
    const text = typeof content === "string" ? content
      : Array.isArray(content) ? content.filter((c) => c && (c.type === "text" || typeof c.text === "string")).map((c) => c.text).join("") : "";
    const calls = ev.tool_calls || ev.message?.tool_calls;
    if (role === "assistant" && text && !(calls && calls.length)) st.final = text;
    if (role === "assistant" && Array.isArray(calls) && calls.length) {
      return calls.map((c) => {
        const name = c.function?.name || c.name || "tool";
        let a = c.function?.arguments ?? c.arguments ?? {};
        if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = {}; } }
        const target = a.path || a.file_path || a.pattern || a.query || a.url || "";
        return `${name}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
      }).join("; ");
    }
    return null;
  },

  async models() { return [...readFileSync(join(userVibeHome(), "config.toml"), "utf8").matchAll(/^\s*alias\s*=\s*"([^"]+)"/gm)].map((m) => m[1]); },
  // Not in the output: the model of the user's Vibe config.
  defaultModel() {
    try { return readFileSync(join(userVibeHome(), "config.toml"), "utf8").match(/^active_model\s*=\s*"([^"]+)"/m)?.[1] || null; } catch { return null; }
  },
  effortUsed: (o, caps) => (o.sessionId || o.effort === "medium" || !caps.thinkingLevels.includes(o.effort) ? null : o.effort),

  afterRun(st, r) {
    // export.json (with --output-dir) has the usage and the outcome.
    if (st.outDir) {
      try {
        const ex = JSON.parse(readFileSync(join(st.outDir, "export.json"), "utf8"));
        if (ex.usage || ex.token_usage) st.usage = ex.usage || ex.token_usage;
        if (!st.final && Array.isArray(ex.messages)) {
          const last = [...ex.messages].reverse().find((m) => m.role === "assistant" && typeof m.content === "string" && m.content);
          if (last) st.final = last.content;
        }
        if (ex.session_id && !st.sessionId) st.sessionId = ex.session_id;
      } catch { /* no export */ }
    }
    if (r.code === 0) st.error = null; // a refused tool is reported as an error too, the run went on
    if (r.code === 3) st.error ||= "Mistral stopped early (turn, time or budget limit, or the model declined).";
  },

  finalText(st) { return st.final || ""; },

  usageText(st) {
    const u = st.usage;
    if (!u || typeof u !== "object") return "";
    const inT = u.input_tokens ?? u.prompt_tokens, outT = u.output_tokens ?? u.completion_tokens;
    const parts = [];
    if (inT !== undefined) parts.push(`${inT} in`);
    if (outT !== undefined) parts.push(`${outT} out`);
    let s = parts.length ? `tokens: ${parts.join(", ")}` : "";
    const cost = u.cost ?? u.price;
    if (typeof cost === "number") s += `${s ? ", " : ""}cost: $${cost.toFixed(4)}`;
    return s;
  },
};
