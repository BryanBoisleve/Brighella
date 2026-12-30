// Adapter: GitHub Copilot CLI (`copilot -p`) as the called agent.
//
// Copilot's file tools have no OS sandbox: limits are enforced by the CLI. Checked live with
// Copilot 1.0.129 (npm run test:live):
//   - an allowlist of tools: no shell, no subagent, no MCP server. On top of it, the CLI is told
//     not to start any process (COPILOT_ALLOW_PROCESS_SPAWN);
//   - paths outside cwd are refused, the temporary folder included;
//   - deny_paths are deny rules, which win over every other rule. `grep` is not offered: it
//     starts ripgrep, and no process may start;
//   - a COPILOT_HOME of Brighella's own (state folder): no user setting, plugin or MCP server.
//     The sign-in stays in the system keychain (or in COPILOT_GITHUB_TOKEN / GH_TOKEN); only the
//     name of the signed-in account is copied, so that Copilot finds it there;
//   - the folder is not trusted: its MCP servers and hooks are not loaded.
import { output, spawnSyncBin } from "../proc.mjs";
import { stateDir } from "../paths.mjs";
import { userCopilot } from "../chat-sources.mjs";
import { mkdirSync, realpathSync, symlinkSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

const capsCache = new Map();
const snippet = (t, n = 160) => { const s = String(t).replace(/\s+/g, " ").trim(); return s.length > n ? `...${s.slice(-n)}` : s; };
export const copilotHome = () => join(stateDir(), "copilot-home");

// ~/.copilot/config.json starts with comment lines.
export function signedInAccount() {
  try {
    const text = readFileSync(join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "config.json"), "utf8");
    const { loggedInUsers, lastLoggedInUser } = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
    return { loggedInUsers, lastLoggedInUser };
  } catch { return null; }
}

// deny_paths -> Copilot patterns: a relative one matches at any depth.
export function denyRules(denyPaths) {
  const out = [];
  for (const raw of denyPaths || []) {
    const p = raw.trim();
    if (!p) continue;
    if (p.startsWith("~/") || isAbsolute(p)) {
      const abs = p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
      const dir = abs.replace(/[\\/]\*\*$/, "");
      out.push(dir, `${dir}/**`);
    } else out.push(p, p.startsWith("**/") ? p.slice(3) : `**/${p}`);
  }
  return [...new Set(out)];
}

// "auto", the default, chooses the model itself and refuses an effort: the call would fail.
const takesEffort = (o, caps) => !!(caps.effort && o.model && o.model !== "auto" && o.effort && o.effort !== "medium");

export default {
  id: "copilot",
  label: "Copilot",
  tool: "ask_copilot",
  binName: "copilot",
  binSetting: "copilot_bin",
  envBin: "BRIGHELLA_COPILOT_BIN",
  enforcesDenyPaths: () => true,
  weakSandbox: true,
  usesOutFile: false,

  description:
    "Hand a task or a question to GitHub Copilot (Copilot CLI, uses your GitHub account) and get its final answer. " +
    "No OS sandbox: limits are enforced by the Copilot CLI. It reads files inside cwd only, and is read-only by default; write=true lets it edit files inside cwd. No shell. " +
    "Web access only with web_search=true. Sensitive paths (keys, .env...) are denied. " +
    "Returns a session_id: pass it back to continue the same session. background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
    model: { type: "string" },
  },

  images: "option",
  // Only in its help: the lines under `model`.
  models: async (bin, spawnBin) => [...((await output(spawnBin, bin, ["help", "config"])).match(/^\s*`model`:.*\n((?:\s*- ".*"\s*\n)+)/m)?.[1] || "").matchAll(/"([\w.-]+)"/g)].map((m) => m[1]),

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["--help"], { encoding: "utf8", timeout: 30_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (f) => help.includes(f);
    const caps = { ok: r.status === 0, tools: has("--available-tools"), denyTool: has("--deny-tool"), noTemp: has("--disallow-temp-dir"),
      json: has("--output-format"), noMcp: has("--disable-builtin-mcps"), sessionId: has("--session-id"), noAsk: has("--no-ask-user"),
      noUpdate: has("--no-auto-update"), noTelemetry: has("--disable-client-telemetry"), noSync: has("--sync-session"), stream: has("--stream"),
      effort: has("--reasoning-effort") };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    const missing = ["tools", "denyTool", "noTemp", "json", "noMcp"].filter((k) => !caps[k]);
    if (missing.length) throw new Error(`this Copilot CLI has no option for ${missing.join(", ")}, so Brighella cannot restrict it. Update it (npm install -g @github/copilot).`);
    const tools = ["view", "glob", ...(o.write ? ["create", "edit", "apply_patch"] : []), ...(o.webSearch ? ["web_fetch"] : []), ...(o.chat?.tools?.names || []).map((n) => `brighella_tools-${n}`)];
    const args = ["-p", o.prompt, "--output-format", "json", "--disable-builtin-mcps", "--disallow-temp-dir", `--available-tools=${tools.join(",")}`];
    if (o.write) args.push("--allow-tool=write"); else args.push("--deny-tool=write");
    args.push("--deny-tool=shell");
    if (o.chat?.tools) {
      const f = join(dirname(o.outDir), "mcp.json");
      writeFileSync(f, JSON.stringify({ mcpServers: { brighella_tools: { type: "http", url: o.chat.tools.url, headers: { Authorization: `Bearer ${o.chat.tools.token}` }, tools: ["*"], timeout: 900_000 } } }), { mode: 0o600 });
      args.push("--additional-mcp-config", `@${f}`, "--allow-tool=brighella_tools");
    }
    if (o.webSearch) args.push("--allow-all-urls"); else args.push("--deny-tool=url");
    for (const p of denyRules(o.denyPaths)) args.push(`--deny-tool=read(${p})`, ...(o.write ? [`--deny-tool=write(${p})`] : []));
    if (caps.noAsk) args.push("--no-ask-user");
    if (caps.noUpdate) args.push("--no-auto-update");
    if (caps.noTelemetry) args.push("--disable-client-telemetry");
    if (caps.noSync) args.push("--sync-session=off");
    if (caps.stream) args.push("--stream", "off");
    if (o.model) args.push("--model", o.model);
    for (const f of o.images || []) args.push("--attachment", f);
    if (takesEffort(o, caps)) args.push("--reasoning-effort", o.effort);
    if (caps.sessionId) args.push(`--session-id=${o.sessionId || (o.newSessionId = randomUUID())}`);
    return args;
  },

  env(o) {
    const home = o?.chat ? `${copilotHome()}-chat` : copilotHome();
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (o?.chat) {
      // The user's conversations, with Brighella's settings.
      const theirs = join(userCopilot(), "session-state"), ours = join(home, "session-state");
      mkdirSync(theirs, { recursive: true, mode: 0o700 });
      try { symlinkSync(theirs, ours, "junction"); } catch (e) { if (e.code !== "EEXIST") throw e; }
      if (realpathSync(ours) !== realpathSync(theirs)) throw new Error(`${ours} does not lead to your Copilot conversations any more. Delete it, then try again.`);
    }
    const account = signedInAccount(), f = join(home, "config.json");
    if (account) { writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(account), { mode: 0o600 }); renameSync(`${f}.${process.pid}.tmp`, f); }
    const keep = /^COPILOT_(GITHUB_TOKEN|GH_HOST|PROVIDER_.*)$/i;
    const drop = Object.fromEntries(Object.keys(process.env).filter((k) => /^COPILOT_/i.test(k) && !keep.test(k)).map((k) => [k, undefined]));
    return { ...drop, COPILOT_HOME: home, COPILOT_ALLOW_PROCESS_SPAWN: "false", COPILOT_PLUGIN_DIR_ONLY: "true", COPILOT_AUTO_UPDATE: "false", COPILOT_DISABLE_LOGIN_SHELL_ENV: "1" };
  },

  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    const d = ev.data || {};
    if (ev.type === "session.start" && d.sessionId) st.sessionId = d.sessionId;
    if (ev.type === "session.auto_mode_resolved" && d.chosenModel) st.model = d.chosenModel;
    if (ev.type === "session.error") st.error = d.message || d.errorType || "error";
    if (ev.type === "assistant.message") {
      const u = (st.usage ||= { output_tokens: 0 });
      u.output_tokens += d.outputTokens || 0;
      if (d.model) st.model = d.model;
      if (d.content && !d.toolRequests?.length) { st.final = d.content; st.error = null; return `Copilot: ${snippet(d.content)}`; }
    }
    if (ev.type === "tool.execution_start") {
      const a = d.arguments || {};
      const target = a.path || a.pattern || a.url || "";
      return `${d.toolName || "tool"}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
    }
    if (ev.type === "result") {
      if (ev.sessionId) st.sessionId = ev.sessionId;
      if (ev.usage) st.usage = { ...(st.usage || {}), premium_requests: ev.usage.premiumRequests };
    }
    return null;
  },

  effortUsed: (o, caps) => (takesEffort(o, caps) ? o.effort : null),

  finalText(st) { return st.final || ""; },

  usageText(st) {
    const u = st.usage;
    if (!u) return "";
    return [u.output_tokens ? `tokens: ${u.output_tokens} out` : "", u.premium_requests ? `premium requests: ${u.premium_requests}` : ""].filter(Boolean).join(", ");
  },
};
