// Adapter: Codex CLI as the called agent (`codex exec --json`).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const capsCache = new Map();

export default {
  id: "codex",
  label: "Codex",
  tool: "ask_codex",
  binName: "codex",
  binSetting: "codex_bin",
  envBin: "BRIGHELLA_CODEX_BIN",
  enforcesDenyPaths: false,
  usesOutFile: true,

  description:
    "Hand a task or a question to Codex (OpenAI, uses your ChatGPT plan) and get its final answer. " +
    "Sandbox: read-only by default; write=true lets it edit files inside cwd only; its shell commands never get network; " +
    "built-in web search only with web_search=true. Note: Codex can READ files anywhere on this machine, cwd only limits writing. " +
    "Write calls lock the folder against other conversations and return the list of changed files. " +
    "Returns a session_id: pass it back to continue the same Codex session (it keeps its original sandbox). " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high", "xhigh"], description: "Reasoning effort (default from settings, capped by max_effort)." },
    subagents: { type: "boolean", description: "Let Codex start its own sub-agents (more quota). Default from settings." },
  },

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSync(bin, ["exec", "--help"], { encoding: "utf8", timeout: 20_000 });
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
    };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    const common = [];
    if (caps.effort) common.push("--effort", o.effort);
    if (caps.webSearch) common.push("--web-search", o.webSearch ? "live" : "disabled");
    if (caps.skipGitCheck) common.push("--skip-git-repo-check");
    common.push("--json");
    if (caps.outFile) common.push("-o", o.outFile);
    if (o.model) common.push("-m", o.model);
    if (o.sessionId) return ["exec", "resume", o.sessionId, ...common, o.prompt];
    return ["exec", "-C", o.cwd, "-s", o.write ? "workspace-write" : "read-only",
      "-c", "sandbox_workspace_write.network_access=false",
      ...(caps.subagents ? [o.subagents ? "--subagents" : "--no-subagents"] : []),
      ...common, o.prompt];
  },

  // st: { sessionId, final, usage, error } ; returns a progress message or null.
  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    const id = ev.thread_id || ev.session_id || ev.conversation_id;
    if (id && !st.sessionId) st.sessionId = id;
    if (ev.usage) st.usage = ev.usage;
    if (ev.type === "error" || ev.type === "turn.failed") st.error = ev.message || ev.error?.message || st.error;
    const item = ev.item;
    if (item && ev.type === "item.completed" && (item.type === "agent_message" || item.item_type === "assistant_message") && item.text)
      st.final = item.text;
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
