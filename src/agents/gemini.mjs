// Adapter: Google Antigravity CLI (`agy`, Gemini models) as the called agent.
//
// Safety comes from per-session settings (`--settings`, never saved) built so that no action
// ever needs a permission prompt: in headless mode a prompt does not just fail, it ends the run
// with no answer. Everything Brighella refuses is an explicit deny rule instead (deny rules beat
// allow rules and apply in every mode); the model sees the error and carries on.
//
//   read-only : default mode; deny write_file(*), command(*), mcp(*), web (unless web_search);
//               reads anywhere except deny_paths.
//   write     : accept-edits (workspace edits), terminal sandbox (no network, ~/.ssh and .env
//               blocked by the OS sandbox), no access outside the workspace except reads
//               (allow read_file(*)); a write outside cwd needs a prompt, so the run stops
//               before writing anything.
import { spawnSyncBin } from "../proc.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";

const capsCache = new Map();

// Last words of a text, on one line, for progress notifications.
const snippet = (t, n = 160) => { const s = String(t).replace(/\s+/g, " ").trim(); return s.length > n ? `...${s.slice(-n)}` : s; };
const IGNORED = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".tox", "dist", "build"]);
const SCAN_LIMIT = 20_000, MATCH_LIMIT = 500;

// Brighella deny_paths -> absolute paths agy rules understand (no globs, no ~ in agy rules).
// "~/x/**" and "/x/**" become the folder; relative patterns ("**/.env", "*.pem") are matched
// against the files present in cwd now.
// Names a pattern can produce, for files that do not exist yet: "**/.env" -> ".env",
// "**/.env.*" -> the usual variants. Patterns such as "*.pem" cannot be listed in advance.
const ENV_VARIANTS = ["local", "development", "production", "test", "staging", "development.local", "production.local", "test.local"];
function futureNames(pattern) {
  const base = pattern.replace(/^\*\*\//, "");
  if (!base.includes("*")) return [base];
  const m = base.match(/^([^*]+)\.\*$/); // e.g. ".env.*"
  return m ? ENV_VARIANTS.map((v) => `${m[1]}.${v}`) : [];
}
const DIR_LIMIT = 200;

export function denyTargets(denyPaths, cwd) {
  const out = new Set(), patterns = [], future = [];
  for (const raw of denyPaths || []) {
    const p = raw.trim().replace(/[\\/]\*\*$/, "");
    if (!p) continue;
    if (p.startsWith("~/")) out.add(join(homedir(), p.slice(2)));
    else if (isAbsolute(p)) out.add(p);
    else {
      patterns.push(new RegExp(`^${p.replace(/^\*\*\//, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`));
      future.push(...futureNames(p));
    }
  }
  if (patterns.length && cwd) {
    let seen = 0;
    const dirs = [];
    const walk = (d) => {
      if (dirs.length < DIR_LIMIT) dirs.push(d);
      let entries;
      try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (++seen > SCAN_LIMIT || out.size > MATCH_LIMIT) return;
        if (IGNORED.has(e.name)) continue;
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (patterns.some((r) => r.test(e.name))) out.add(p);
      }
    };
    walk(cwd);
    // Also deny these names where they do not exist yet, so a file the agent creates during the
    // call is covered too (agy rules match exact paths only).
    for (const d of dirs) for (const n of future) { if (out.size > MATCH_LIMIT * 4) break; out.add(join(d, n)); }
  }
  return [...out];
}

const WEB = ["read_url(*)", "execute_url(*)"];

function configured() { try { return Object.keys(JSON.parse(readFileSync(join(homedir(), ".gemini", "config", "mcp_config.json"), "utf8")).mcpServers || {}); } catch { return []; } }
const otherServers = () => configured().filter((n) => n !== "brighella");

export function sessionSettings(o) {
  // No MCP: the called agent cannot call back. With the user's tools, in the chat, only the Brighella
  // server of Antigravity, which then gives these tools and none of its own (tools-proxy.mjs).
  const mine = o.chat?.tools, deny = [...(mine ? otherServers().map((n) => `mcp(${n}/*)`) : ["mcp(*)"]), "download_url(*)"];
  const allow = mine ? ["mcp(brighella/*)"] : [];
  if (o.webSearch) allow.push(...WEB); else deny.push(...WEB);
  for (const t of denyTargets(o.denyPaths, o.cwd)) deny.push(`read_file(${t})`, `write_file(${t})`);
  if (!o.write) {
    return {
      agentMode: "", toolPermission: "request-review", allowNonWorkspaceAccess: true,
      permissions: { allow, deny: ["write_file(*)", "command(*)", ...deny] },
    };
  }
  return {
    agentMode: "accept-edits", toolPermission: "proceed-in-sandbox", enableTerminalSandbox: true,
    allowNonWorkspaceAccess: false,
    permissions: { allow: ["read_file(*)", ...allow], deny: ["unsandboxed(*)", ...deny] },
  };
}

export default {
  id: "gemini",
  label: "Gemini",
  tool: "ask_gemini",
  binName: "agy",
  binSetting: "gemini_bin",
  envBin: "BRIGHELLA_GEMINI_BIN",
  // Where the installers put it.
  fallbackBins: () => process.platform === "win32"
    ? [join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "agy", "agy.exe"), join(homedir(), ".local", "bin", "agy.exe")]
    : [join(homedir(), ".local", "bin", "agy")],
  enforcesDenyPaths: (caps) => !!caps.settings,
  usesOutFile: false,

  description:
    "Hand a task or a question to Gemini (Google Antigravity CLI, uses your Google account) and get its final answer. " +
    "Read-only by default: no edits, no shell. write=true lets it edit files inside cwd only and run sandboxed shell commands without network. " +
    "Web access only with web_search=true. Sensitive paths (keys, .env, ~/.ssh...) are denied. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Gemini conversation. " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["none", "low", "medium", "high", "xhigh", "max"] },
    model: { type: "string", description: "See `agy models`." },
  },

  images: "read",

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["--help"], { encoding: "utf8", timeout: 20_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (flag) => new RegExp(`(^|\\s)${flag.replace(/-/g, "\\-")}(\\s|$)`, "m").test(help);
    const caps = {
      ok: has("--print"),
      settings: has("--settings"),
      sandbox: has("--sandbox"),
      effort: has("--effort"),
      conversation: has("--conversation"),
    };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    // Without these the limits would silently not apply.
    if (!caps.settings || (o.write && !caps.sandbox)) throw new Error(`this Antigravity CLI has no ${caps.settings ? "--sandbox" : "--settings"} option, so Brighella cannot restrict it. Update it.`);
    if (o.chat?.tools && !configured().includes("brighella")) throw new Error("Gemini gets your tools through the Brighella server of Antigravity, which is not set up. Run `brighella setup`.");
    const args = ["--print", o.prompt, "--output-format", "stream-json"];
    if (caps.settings) args.push("--settings", JSON.stringify(sessionSettings(o)));
    if (caps.sandbox && o.write) args.push("--sandbox");
    if (o.model) args.push("--model", o.model);
    if (caps.effort && o.effort) args.push("--effort", o.effort);
    if (o.sessionId && caps.conversation) args.push("--conversation", o.sessionId);
    return args;
  },

  env: (o) => (o.chat?.tools ? { BRIGHELLA_TOOLS_URL: o.chat.tools.url, BRIGHELLA_TOOLS_TOKEN: o.chat.tools.token } : {}),

  // Events: {"event":"init"}, {"event":"step_update"} (many), {"event":"result"}.
  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    const body = ev[ev.event] || {};
    const id = body.conversation_id || ev.conversation_id;
    if (id && !st.sessionId) st.sessionId = id;
    if (ev.event === "result") {
      if (typeof body.response === "string") st.final = body.response;
      if (body.usage) st.usage = body.usage;
      if (body.status && body.status !== "SUCCESS") st.error = body.error?.message || body.error || `status ${body.status}`;
      return null;
    }
    if (ev.event !== "step_update") return null;
    if (body.step_type === "agent_response" && typeof body.text_delta === "string") {
      st.texts ||= {};
      st.texts[body.step_index] = (st.texts[body.step_index] || "") + body.text_delta;
      st.lastStep = body.step_index;
      if (st.texts[body.step_index].trim()) return `Gemini: ${snippet(st.texts[body.step_index])}`;
    }
    if (body.step_type === "tool" && body.state === "ACTIVE" && body.tool_name) {
      const p = body.tool_info?.parameters || {};
      const target = p.Path || p.AbsolutePath || p.TargetFile || p.CommandLine || p.Command || p.Url || p.Query || "";
      return `${body.tool_name}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
    }
    return null;
  },

  // Not in the output: the model of the user's Antigravity settings, whose name ends with an effort.
  defaultModel() {
    try { return String(JSON.parse(readFileSync(join(homedir(), ".gemini", "antigravity-cli", "settings.json"), "utf8")).model || "").replace(/\s*\([^)]*\)$/, "") || null; } catch { return null; }
  },
  models(bin, spawnBin) {
    return new Promise((resolve, reject) => {
      const c = spawnBin(bin, ["models"], { stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
      let text = "";
      c.stdout.setEncoding("utf8").on("data", (d) => (text += d));
      c.on("error", reject);
      c.on("close", () => resolve(text.split("\n").map((l) => l.split("\t")[0].trim()).filter((x) => /^[a-z][\w.-]+$/.test(x))));
    });
  },
  openArgs: (o) => ["--conversation", o.sessionId],

  // A permission prompt in headless mode ends the run with no answer: say why.
  afterRun(st, r) {
    if (st.final) return;
    const m = r.stderr.match(/a tool required the "([^"]+)" permission/);
    if (m) {
      st.error = `Gemini stopped before finishing: it tried an action that needs the "${m[1]}" permission, which Brighella does not grant ` +
        `(${st.write ? "outside cwd" : "read-only call"}).`;
    }
  },

  finalText(st) {
    if (st.final) return st.final;
    return st.texts && st.lastStep !== undefined ? st.texts[st.lastStep] : "";
  },

  usageText(st) {
    const u = st.usage;
    if (!u || typeof u !== "object") return "";
    const parts = [];
    if (u.input_tokens !== undefined) parts.push(`${u.input_tokens} in`);
    if (u.cache_read_tokens) parts.push(`${u.cache_read_tokens} cached`);
    if (u.output_tokens !== undefined) parts.push(`${u.output_tokens} out`);
    if (u.thinking_tokens) parts.push(`${u.thinking_tokens} thinking`);
    return parts.length ? `tokens: ${parts.join(", ")}` : "";
  },
};

