// Adapter: Claude Code as the called agent (`claude -p --output-format stream-json`).
import { spawnSyncBin } from "../proc.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const capsCache = new Map();

// Last words of a text, on one line, for progress notifications.
const snippet = (t, n = 160) => { const s = String(t).replace(/\s+/g, " ").trim(); return s.length > n ? `...${s.slice(-n)}` : s; };

// In a permission rule "/x" is relative to the settings; "//x" is the disk, and C:\x is //c/x.
// A folder is denied with all it holds.
export function rulePaths(raw) {
  let p = raw.trim();
  if (!p) return [];
  if (/^[A-Za-z]:[\\/]/.test(p)) p = `//${p[0].toLowerCase()}/${p.slice(3).replace(/\\/g, "/")}`;
  else if (p.startsWith("/")) p = `/${p.replace(/^\/+/, "/")}`;
  return p.endsWith("*") ? [p] : [p, `${p.replace(/\/$/, "")}/**`];
}

export default {
  id: "claude",
  label: "Claude",
  tool: "ask_claude",
  binName: "claude",
  binSetting: "claude_bin",
  envBin: "BRIGHELLA_CLAUDE_BIN",
  enforcesDenyPaths: () => true,
  usesOutFile: false,

  description:
    "Hand a task or a question to Claude (Anthropic, uses your Claude plan) and get its final answer. " +
    "Claude works in cwd with Read, Grep and Glob; write=true adds Edit and Write, accepted inside cwd only; no shell; " +
    "web tools only with web_search=true. Sensitive paths (keys, .env, ~/.ssh...) are denied. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Claude session. " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
    model: { type: "string", description: "e.g. haiku, sonnet, opus." },
  },

  images: "read",
  readsAnywhere: true,
  pdf: true,

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["--help"], { encoding: "utf8", timeout: 20_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (flag) => help.includes(flag);
    const caps = {
      ok: r.status === 0,
      tools: has("--tools"),
      allowedTools: has("--allowed-tools") || has("--allowedTools"),
      permissionPrompts: has("--permission-prompts"),
      manualMode: /"manual"/.test(help),
      effort: has("--effort"),
      budget: has("--max-budget-usd"),
      sessionId: has("--session-id"),
      strictMcp: has("--strict-mcp-config"),
      noSlash: has("--disable-slash-commands"),
      settings: has("--settings"),
      promptTool: has("--permission-prompt-tool"),
    };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    // Without these the limits below would silently not apply.
    const missing = ["tools", "allowedTools", "settings", "strictMcp"].filter((k) => !caps[k]);
    if (missing.length) throw new Error(`this Claude Code has no option for ${missing.join(", ")}, so Brighella cannot restrict it. Update Claude Code.`);
    const tools = ["Read", "Grep", "Glob"];
    const allowed = o.strictRead ? [] : ["Read", "Grep", "Glob"];
    if (o.write) tools.push("Edit", "Write", "NotebookEdit");
    if (o.webSearch) { tools.push("WebSearch", "WebFetch"); allowed.push("WebSearch", "WebFetch"); }

    const deny = [];
    for (const p of (o.denyPaths || []).flatMap(rulePaths)) for (const t of ["Read", "Edit", "Write"]) deny.push(`${t}(${p})`);

    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    // The user's tools, for a message of the chat: through the page (gateway.mjs), and those Claude Code
    // is signed in to by Claude Code itself. It then loads the user's settings, never the project's,
    // which could allow a tool without asking. Whatever would ask, asks on the page.
    const mine = o.chat?.tools, native = mine && (mine.native || mine.only);
    if (native && !caps.promptTool) throw new Error("this Claude Code cannot ask you before it uses your tools. Update Claude Code.");
    if (!native) args.push("--strict-mcp-config"); // no other MCP server: no loop back
    if (mine) {
      const f = join(dirname(o.outDir), "mcp.json"); // not on the command line, which other accounts can read
      writeFileSync(f, JSON.stringify({ mcpServers: { brighella_tools: { type: "http", url: o.chat.tools.url, headers: { Authorization: `Bearer ${o.chat.tools.token}` } } } }), { mode: 0o600 });
      args.push("--mcp-config", f);
      if (!mine.only) allowed.push(...mine.names.map((n) => `mcp__brighella_tools__${n}`));
      if (native) args.push("--setting-sources", "user", "--permission-prompt-tool", "mcp__brighella_tools__approve", "--disallowed-tools", ["mcp__brighella", ...(mine.native?.deny || mine.deny)].join(","));
      if (native && !mine.only && existsSync(join(o.cwd, "CLAUDE.md"))) args.push("--append-system-prompt", "This project has instructions in CLAUDE.md: read them before you work on it.");
    }
    if (caps.noSlash) args.push("--disable-slash-commands");
    if (caps.tools) args.push("--tools", mine?.only ? "" : tools.join(","));
    if (caps.allowedTools && allowed.length) args.push("--allowed-tools", allowed.join(","));
    args.push("--permission-mode", o.write ? "acceptEdits" : caps.manualMode ? "manual" : "default");
    if (caps.permissionPrompts) args.push("--permission-prompts", native ? "host" : "none");
    if (caps.settings && deny.length) args.push("--settings", JSON.stringify({ permissions: { deny } }));
    if (o.model) args.push("--model", o.model);
    if (caps.effort && o.effort) args.push("--effort", o.effort);
    if (caps.budget && o.maxBudgetUsd != null) args.push("--max-budget-usd", String(o.maxBudgetUsd));
    if (o.sessionId) args.push("--resume", o.sessionId);
    else if (caps.sessionId) args.push("--session-id", (o.newSessionId = randomUUID()));
    args.push("--", o.prompt);
    return args;
  },

  env: (o) => (o.chat?.tools ? { MCP_TOOL_TIMEOUT: "900000" } : {}),

  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    if (ev.session_id && !st.sessionId) st.sessionId = ev.session_id;
    if (ev.type === "system" && ev.subtype === "init" && ev.model) st.model = ev.model;
    if (ev.type === "result") {
      st.final = typeof ev.result === "string" ? ev.result : st.final;
      st.usage = { ...(ev.usage || {}), cost: ev.total_cost_usd, turns: ev.num_turns };
      if (ev.is_error) st.error = ev.result || ev.subtype || "error";
      return null;
    }
    if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
      const text = ev.message.content.filter((c) => c.type === "text" && c.text).map((c) => c.text).join(" ");
      const uses = ev.message.content.filter((c) => c.type === "tool_use");
      if (!uses.length && text) return `Claude: ${snippet(text)}`;
      if (uses.length) {
        return uses.map((u) => {
          const i = u.input || {};
          const target = i.file_path || i.path || i.pattern || i.query || i.url || "";
          return `${u.name}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
        }).join("; ");
      }
    }
    return null;
  },

  models: async () => ["opus", "sonnet", "haiku"],
  levelModel: (level) => (level === "quick" ? "haiku" : "opus"),
  openArgs: (o) => ["--resume", o.sessionId],

  finalText(st) { return st.final || ""; },

  usageText(st) {
    const u = st.usage;
    if (!u) return "";
    const parts = [];
    if (u.input_tokens !== undefined) parts.push(`${u.input_tokens} in`);
    if (u.output_tokens !== undefined) parts.push(`${u.output_tokens} out`);
    let s = parts.length ? `tokens: ${parts.join(", ")}` : "";
    if (typeof u.cost === "number") s += `${s ? ", " : ""}cost: $${u.cost.toFixed(4)}`;
    return s;
  },
};
