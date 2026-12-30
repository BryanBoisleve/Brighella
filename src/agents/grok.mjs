// Adapter: Grok Build, xAI's official CLI (`grok -p`), as the called agent. macOS and Linux.
//
// Limits come from Grok's own OS sandbox (Seatbelt on macOS, Landlock and bubblewrap on Linux),
// through a profile written by Brighella. Checked live with Grok 1.0.116 (npm run test:live):
//   - based on "strict": reads limited to cwd and system folders, writes to cwd for write calls
//     only; deny_paths are refused by the kernel. Grok does not start if the profile cannot apply.
//     "strict" also reads ~/Library and writes to the temporary folders: closed here;
//   - tools are an allowlist: no shell, no subagent; web tools only with web_search=true;
//   - a GROK_HOME of Brighella's own (state folder), so that no user setting, hook, plugin or MCP
//     server is loaded. Grok also imports those of Claude Code and Cursor by default, Brighella
//     itself included: turned off;
//   - the folder is not trusted, so its .grok/config.toml cannot add anything.
// The user's sign-in stays where it is (GROK_AUTH_PATH): copying it could sign them out when the
// token is renewed. The process must be able to read it; the tools are not allowed to.
// On Windows Grok has no sandbox: refused.
import { output, spawnSyncBin, which } from "../proc.mjs";
import { stateDir } from "../paths.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const capsCache = new Map();
const snippet = (t, n = 160) => { const s = String(t).replace(/\s+/g, " ").trim(); return s.length > n ? `...${s.slice(-n)}` : s; };
export const grokHome = () => join(stateDir(), "grok-home");
const userHome = () => process.env.GROK_HOME || join(homedir(), ".grok");
const authPath = () => process.env.GROK_AUTH_PATH || join(userHome(), "auth.json");

// The sign-in lasts a few hours, and Grok cannot renew it from inside the sandbox: it would wait five
// minutes, then fail. An expired one is renewed first by the user's own Grok, with a command that
// asks no model.
const expired = () => {
  try { const l = Object.values(JSON.parse(readFileSync(authPath(), "utf8"))).map((x) => Date.parse(x?.expires_at)).filter(Number.isFinite); return l.length > 0 && Math.max(...l) < Date.now() + 60_000; } catch { return false; }
};
export function renewSignIn(bin) {
  if (!expired()) return;
  spawnSyncBin(bin, ["models"], { stdio: "ignore", timeout: 20_000, cwd: homedir() });
  if (expired()) throw new Error("the Grok sign-in has expired and could not be renewed. Run `grok login` in a terminal.");
}

// deny_paths -> entries of a Grok profile. Relative patterns apply at any depth.
export function denyEntries(denyPaths, platform = process.platform) {
  const out = [];
  for (const raw of denyPaths || []) {
    const p = raw.trim();
    if (!p) continue;
    if (p.startsWith("~/") || isAbsolute(p)) {
      const dir = p.replace(/\/\*\*$/, "");
      // On Linux Grok creates what a missing exact entry of a profile names: only list what exists.
      if (platform === "linux" && !/[*?[]/.test(dir) && !existsSync(dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir)) continue;
      out.push(dir);
    } else out.push(p.startsWith("**/") ? p : `**/${p}`);
  }
  return [...new Set(out)];
}

// Folders the "strict" profile opens besides cwd.
const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/dev", "/proc", "/sys", "/run", "/var", "/tmp", "/private", "/System", "/Library"];
const LIBRARY = () => join(homedir(), "Library");
// Grok's grep runs ripgrep from PATH, and fails on every call without it. The profile must let it
// run from where it is (Homebrew's folder is closed by default).
function ripgrepDir() {
  try { return dirname(realpathSync(which("rg"))); } catch { return null; }
}
const inside = (p, dir) => p === dir || p.startsWith(`${dir}/`);

const t = (v) => (Array.isArray(v) ? `[${v.map(t).join(", ")}]` : JSON.stringify(v)); // TOML value
export function profiles(denyPaths, cwd = "/") {
  const deny = [...denyEntries(denyPaths), ...(process.platform === "darwin" && !inside(cwd, LIBRARY()) ? [LIBRARY()] : [])], readable = [dirname(authPath()), ripgrepDir()].filter(Boolean);
  const id = createHash("sha256").update(JSON.stringify([deny, readable])).digest("hex").slice(0, 8);
  const names = { read: `brighella-read-${id}`, write: `brighella-write-${id}` };
  const one = (name, write) => [`[profiles.${name}]`, 'extends = "strict"', "restrict_network = true", `workspace_write = ${write}`,
    `read_only = ${t(readable)}`, `deny = ${t(deny)}`, ""];
  return { names, text: [...one(names.read, false), ...one(names.write, true)].join("\n") };
}

export default {
  id: "grok",
  label: "Grok",
  tool: "ask_grok",
  binName: "grok",
  binSetting: "grok_bin",
  envBin: "BRIGHELLA_GROK_BIN",
  fallbackBins: () => [join(homedir(), ".grok", "bin", "grok"), join(homedir(), ".local", "bin", "grok")],
  enforcesDenyPaths: () => true,
  resumeKeepsWrite: true, // a session keeps the sandbox it was created with
  usesOutFile: false,

  description:
    "Hand a task or a question to Grok (xAI's Grok Build CLI, uses your Grok account) and get its final answer. " +
    "OS sandbox: it reads files inside cwd only, and is read-only by default; write=true lets it edit files inside cwd. No shell. " +
    "Web access only with web_search=true. Sensitive paths (keys, .env...) are denied. " +
    "Returns a session_id: pass it back to continue the same session (a session started with write=true needs write=true again). " +
    "background=true returns a job id at once: read the result with get_job.",

  extraSchema: {
    effort: { type: "string", enum: ["low", "medium", "high"] },
    model: { type: "string", description: "See `grok models`." },
  },

  images: "cwd",
  models: async (bin, spawnBin) => [...(await output(spawnBin, bin, ["models"])).matchAll(/^\s*[*-]\s+([\w.-]+)/gm)].map((m) => m[1]),

  capabilities(bin) {
    if (capsCache.has(bin)) return capsCache.get(bin);
    const r = spawnSyncBin(bin, ["--help"], { encoding: "utf8", timeout: 20_000 });
    const help = `${r.stdout || ""}${r.stderr || ""}`;
    const has = (f) => help.includes(f);
    const caps = { ok: r.status === 0, sandbox: has("--sandbox"), tools: has("--tools"), permissionMode: has("--permission-mode"),
      output: has("streaming-json"), sessionId: has("--session-id"), maxTurns: has("--max-turns"), effort: has("--reasoning-effort"),
      noSubagents: has("--no-subagents"), noMemory: has("--no-memory"), noPlan: has("--no-plan"), disableWeb: has("--disable-web-search") };
    capsCache.set(bin, caps);
    return caps;
  },

  build(o, caps) {
    if (process.platform === "win32") throw new Error("Grok has no sandbox on Windows, so Brighella cannot restrict it there. Use it on macOS, Linux or WSL2.");
    const missing = ["sandbox", "tools", "permissionMode", "output", "disableWeb"].filter((k) => !caps[k]);
    if (missing.length) throw new Error(`this Grok CLI has no option for ${missing.join(", ")}, so Brighella cannot restrict it. Run \`grok update\`.`);
    const { names } = profiles(o.denyPaths, o.cwd);
    const tools = ["read_file", "list_dir", ...(ripgrepDir() ? ["grep"] : []), ...(o.write ? ["search_replace", "write"] : []), ...(o.webSearch ? ["web_search", "web_fetch"] : [])];
    const args = ["-p", o.prompt, "--output-format", "streaming-json", "--cwd", o.cwd,
      ...(o.chat?.own ? [] : ["--sandbox", o.write ? names.write : names.read]), "--permission-mode", "dontAsk", "--tools", tools.join(",")];
    // A path no rule covers makes Grok ask, and with nobody to answer it cancels the whole run. So
    // reads and edits are allowed here, refused by rule in the folders the profile leaves open, and
    // refused by the kernel everywhere else. When cwd is in one of those folders, Grok asks (cancels).
    const open = [...SYSTEM, LIBRARY()];
    const plain = !open.some((d) => inside(o.cwd, d));
    if (plain) args.push("--allow", "Read", "--allow", "Grep");
    args.push(...(o.write ? ["--allow", plain ? "Edit" : `Edit(${o.cwd}/**)`] : ["--deny", "Edit"]));
    if (plain) for (const d of open) args.push("--deny", `Read(${d}/**)`, "--deny", `Grep(${d}/**)`, ...(o.write ? ["--deny", `Edit(${d}/**)`] : []));
    if (o.webSearch) args.push("--allow", "WebSearch", "--allow", "WebFetch"); else args.push("--disable-web-search");
    // The user's own conversation runs in the sandbox it was made with: what ours refuses is refused by rule.
    if (o.chat?.own) for (const p of denyEntries(o.denyPaths, "rules")) for (const x of p.startsWith("**/") || /[*?[]/.test(p) ? [p] : [p, `${p}/**`]) { const abs = x.startsWith("~/") ? join(homedir(), x.slice(2)) : x; for (const k of ["Read", "Grep", "Edit"]) args.push("--deny", `${k}(${abs})`); }
    // The process reads the sign-in, the tools must not.
    for (const d of new Set([dirname(authPath()), grokHome()])) args.push("--deny", `Read(${d}/**)`, "--deny", `Grep(${d}/**)`, "--deny", `Edit(${d}/**)`);
    args.push("--deny", "Bash", ...(o.chat?.tools ? ["--allow", "MCPTool(*)"] : ["--deny", "MCPTool(*)"])); // ours is the only server of this GROK_HOME; a wrong name must be an error, not a question that ends the run
    if (caps.noSubagents) args.push("--no-subagents");
    if (caps.noMemory) args.push("--no-memory");
    if (caps.noPlan) args.push("--no-plan");
    if (caps.maxTurns && o.maxTurns) args.push("--max-turns", String(o.maxTurns));
    if (o.model) args.push("--model", o.model);
    if (caps.effort && o.effort && o.effort !== "medium") args.push("--reasoning-effort", o.effort);
    if (o.sessionId) args.push("--resume", o.sessionId);
    else if (caps.sessionId) args.push("--session-id", (o.newSessionId = randomUUID()));
    return args;
  },

  env(o) {
    if (o.bin) renewSignIn(o.bin);
    if (o.chat?.own) {
      const none = Object.fromEntries(Object.keys(process.env).filter((k) => /^GROK_/i.test(k)).map((k) => [k, undefined]));
      return { ...none, GROK_HOME: userHome(), GROK_AUTH_PATH: process.env.GROK_AUTH_PATH, GROK_DISABLE_AUTOUPDATER: "1", GROK_SUBAGENTS: "0", GROK_MEMORY: "0" };
    }
    const home = grokHome(), f = join(home, "sandbox.toml");
    let { text } = profiles(o.denyPaths, o.cwd);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    let old = "";
    try { old = readFileSync(f, "utf8"); } catch { /* first call */ }
    // Calls with other deny_paths may be starting: their profiles stay in the file.
    if (!old.includes(text)) {
      if (old.length > 200_000) old = "";
      text = `${old || "# Written by Brighella for its Grok calls.\n"}${text}\n`; writeFileSync(`${f}.${process.pid}.tmp`, text); renameSync(`${f}.${process.pid}.tmp`, f);
    }
    // The same file for every call: the address and the key are those of the message.
    if (o.chat?.tools) writeFileSync(join(home, "config.toml"), '# Written by Brighella: the user\'s tools, for the messages of the chat that have them.\n[mcp_servers.brighella_tools]\nurl = "${BRIGHELLA_TOOLS_URL:-http://127.0.0.1:9/}"\nheaders = { "Authorization" = "Bearer ${BRIGHELLA_TOOLS_TOKEN:-none}" }\ntool_timeout_sec = 900\n', { mode: 0o600 });
    const drop = Object.fromEntries(Object.keys(process.env).filter((k) => /^GROK_/i.test(k)).map((k) => [k, undefined]));
    const off = Object.fromEntries(["CLAUDE", "CURSOR"].flatMap((v) => ["MCPS", "HOOKS", "SKILLS", "RULES", "AGENTS", "SESSIONS"].map((k) => [`GROK_${v}_${k}_ENABLED`, "false"])));
    return { ...drop, ...off, ...(o.chat?.tools ? { BRIGHELLA_TOOLS_URL: o.chat.tools.url, BRIGHELLA_TOOLS_TOKEN: o.chat.tools.token } : {}), GROK_HOME: home, GROK_AUTH_PATH: authPath(), GROK_DISABLE_AUTOUPDATER: "1", GROK_SUBAGENTS: "0", GROK_MEMORY: "0",
      GROK_TELEMETRY_ENABLED: "0", GROK_TELEMETRY_TRACE_UPLOAD: "0", GROK_FEEDBACK_ENABLED: "0" };
  },

  parse(line, st) {
    let ev;
    try { ev = JSON.parse(line); } catch { return null; }
    if (ev.type === "text") {
      const text = String(ev.data ?? ev.text ?? "");
      // Text that comes before a tool call is not the answer.
      if (st.newMessage) { st.final = ""; st.newMessage = false; }
      st.final += text;
      return `Grok: ${snippet(st.final)}`;
    }
    if (ev.type === "tool_call") {
      st.newMessage = true;
      const i = ev.rawInput || {};
      const target = i.target_file || i.path || i.file_path || i.target_directory || i.pattern || i.query || i.url || "";
      return `${ev.toolName || ev.title || "tool"}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
    }
    if (ev.type === "error") st.error = ev.message || "error";
    if (ev.type === "end") {
      if (ev.sessionId) st.sessionId = ev.sessionId;
      const [model] = Object.keys(ev.modelUsage || {});
      if (model) st.model = model;
      if (ev.usage) st.usage = { ...ev.usage, cost: ev.total_cost_usd };
      if (/^cancel/i.test(ev.stopReason || "")) st.error ||= "stopped by its CLI: it asked for something Brighella does not allow, most often a file outside cwd. Set cwd to a folder that holds every file it needs.";
      else if (ev.stopReason && ev.stopReason !== "end_turn") st.error ||= `stopped before the end (${ev.stopReason})`;
    }
    return null;
  },

  effortUsed: (o, caps) => (caps.effort && o.effort !== "medium" ? o.effort : null),

  finalText(st) { return st.final || ""; },

  usageText(st) {
    const u = st.usage;
    if (!u) return "";
    return `tokens: ${u.input_tokens} in${u.cache_read_input_tokens ? `, ${u.cache_read_input_tokens} cached` : ""}, ${u.output_tokens} out`;
  },
};
