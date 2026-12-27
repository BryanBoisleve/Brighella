// Adapter: Mistral Vibe CLI (`vibe -p`, Mistral models) as the called agent.
//
// Vibe has no OS sandbox: its limits are enforced by the CLI itself. Brighella keeps it off by
// default (setting `enabled`) and narrows it as far as Vibe allows:
//   - a Brighella-owned VIBE_HOME (state dir), so no user MCP server, no telemetry, the same
//     settings for every call; the user's ~/.vibe/.env (API key) is copied in;
//   - outside_workdir = "deny": file and shell tools may not reach outside cwd;
//   - bash is never allowed, read-only calls also lose write_file and edit, web tools only with
//     web_search=true;
//   - approval policy accept-edits: anything that would need an approval is refused in
//     programmatic mode.
// Network is not cut and deny_paths inside cwd are not enforced by an OS sandbox: Brighella
// refuses a cwd inside a denied folder, Vibe itself asks (so refuses, headless) before .env files.
import { spawnSyncBin } from "../proc.mjs";
import { stateDir } from "../paths.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const capsCache = new Map();
export const vibeHome = () => process.env.BRIGHELLA_VIBE_HOME || join(stateDir(), "vibe-home");
const userVibeHome = () => process.env.VIBE_HOME_USER || join(homedir(), ".vibe");

// Top-level keys Brighella sets; the user's own values for them are dropped.
const OURS = ["enable_telemetry", "default_approval_policy", "outside_workdir", "enable_mcp", "enable_connectors",
  "enable_subagents", "enable_background_processes", "bypass_tool_permissions", "enable_auto_approve", "enable_auto_update", "enable_update_checks"];
// Every shell tool of Vibe (3.2: bash, git_bash, powershell and their _output/_stdin/_sessions/_log_file helpers).
const SHELL_TOOLS = ["re:^(bash|git_bash|powershell)(_|$)"];

// The user's config.toml without MCP servers and without the keys we set, ours first.
export function vibeConfig(userText = "") {
  const out = [];
  let skip = false, inTable = false;
  for (const line of userText.split("\n")) {
    const h = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/);
    if (h) { inTable = true; skip = /^mcp_servers?\b/.test(h[1]) || /^connectors\b/.test(h[1]) || /^tools\.(bash|git_bash|powershell)\b/.test(h[1]); }
    if (skip) continue;
    if (!inTable) {
      const k = (line.match(/^\s*([\w.-]+)\s*=/) || [])[1];
      if (k && OURS.includes(k)) continue;
    }
    out.push(line);
  }
  return [
    "# Written by Brighella for its Mistral calls. Edit ~/.vibe/config.toml instead.",
    "enable_telemetry = false",
    'default_approval_policy = "accept-edits"',
    'outside_workdir = "deny"',
    "enable_mcp = false",
    "enable_connectors = false",
    "enable_subagents = false",
    "enable_background_processes = false",
    "bypass_tool_permissions = false",
    "enable_auto_approve = false",
    "enable_auto_update = false",
    "enable_update_checks = false",
    out.join("\n").trim(),
    "",
    ...["bash", "git_bash", "powershell"].flatMap((t) => [`[tools.${t}]`, 'permission = "never"', ""]),
  ].join("\n");
}

function prepareHome() {
  const home = vibeHome();
  mkdirSync(home, { recursive: true });
  const user = userVibeHome();
  let userText = "";
  try { userText = readFileSync(join(user, "config.toml"), "utf8"); } catch { /* no user config */ }
  const tmp = join(home, `config.toml.${process.pid}.tmp`);
  writeFileSync(tmp, vibeConfig(userText));
  renameSync(tmp, join(home, "config.toml"));
  for (const f of [".env", "trusted_folders.toml"]) {
    if (existsSync(join(user, f))) { try { copyFileSync(join(user, f), join(home, f)); } catch { /* best effort */ } }
  }
  return home;
}

const WRITE_TOOLS = ["write_file", "edit"];
const WEB_TOOLS = ["re:^web"];

export default {
  id: "mistral",
  label: "Mistral",
  tool: "ask_mistral",
  binName: "vibe",
  binSetting: "mistral_bin",
  envBin: "BRIGHELLA_MISTRAL_BIN",
  fallbackBins: () => [join(homedir(), ".local", "bin", process.platform === "win32" ? "vibe.exe" : "vibe")],
  enforcesDenyPaths: () => false,
  weakSandbox: true,
  usesOutFile: false,

  description:
    "Hand a task or a question to Mistral (Mistral Vibe CLI, uses your Mistral account or MISTRAL_API_KEY) and get its final answer. " +
    "No OS sandbox: limits are enforced by the Vibe CLI. Read-only by default (no edits, no shell); write=true lets it edit files inside cwd only, " +
    "never run shell commands. Web tools only with web_search=true. Network is not blocked. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Mistral session. " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high"], description: "Thinking level when the installed Vibe supports it (default from settings, capped by max_effort)." },
    model: { type: "string", description: "Vibe model alias, e.g. mistral-medium-latest. Default from settings or your Vibe config." },
  },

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
      trust: has("--trust"),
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
    if (caps.trust) args.push("--trust");
    if (caps.approvalPolicy) args.push("--approval-policy", "accept-edits");
    if (caps.maxTurns && o.maxTurns) args.push("--max-turns", String(o.maxTurns));
    if (caps.timeLimit && o.timeLimitS) args.push("--time-limit", String(Math.max(10, Math.floor(o.timeLimitS))));
    if (caps.disabledTools) {
      const off = [...SHELL_TOOLS, "task", ...(o.write ? [] : WRITE_TOOLS), ...(o.webSearch ? [] : WEB_TOOLS)];
      for (const t of off) args.push("--disabled-tools", t);
    }
    if (caps.outputDir && o.outDir) args.push("--output-dir", o.outDir);
    if (o.model) args.push("--model", o.model);
    if (o.effort && caps.thinkingLevels.includes(o.effort)) args.push("--thinking", o.effort);
    if (o.sessionId && caps.resume) args.push("--resume", o.sessionId);
    else if (caps.sessionId) args.push("--session-id", (o.newSessionId = randomUUID()));
    return args;
  },

  env() { return { VIBE_HOME: prepareHome() }; },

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
    if (!st.final && r.code === 3) st.error ||= "Mistral stopped early (turn, time or budget limit, or the model declined).";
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
