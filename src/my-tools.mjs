// The MCP servers and the skills the user has set up in their CLIs. Read only, from where each CLI
// keeps them. What the page gets has names, never a command, an address, a header or a key.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { claudeHome } from "./paths.mjs";
import { spawnBin } from "./proc.mjs";

const home = (...p) => join(homedir(), ...p);
const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const json = (f) => { try { return JSON.parse(readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "")); } catch { return {}; } };
const strings = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).map(([k, v]) => [k, String(v)]));

// ${NAME} and ${NAME:-default}, as the CLIs write them.
const filled = (x) => (typeof x === "string" ? x.replace(/\$\{(?:env:)?(\w+)(?::-([^}]*))?\}/g, (_, k, d) => process.env[k] ?? d ?? "") : Array.isArray(x) ? x.map(filled) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, filled(v)])) : x);

// ---------- TOML, as far as a list of servers needs it ----------

// One value at the start of s: { v, rest }.
function value(s) {
  s = s.trimStart();
  const q = s[0];
  if (q === '"') { const m = s.match(/^"(?:[^"\\]|\\.)*"/); if (!m) throw new Error("text"); return { v: JSON.parse(m[0].replace(/\\U([0-9a-fA-F]{8})/g, (_, h) => JSON.stringify(String.fromCodePoint(parseInt(h, 16))).slice(1, -1)).replace(/\t/g, "\\t")), rest: s.slice(m[0].length) }; }
  if (q === "'") { const i = s.indexOf("'", 1); if (i < 0) throw new Error("text"); return { v: s.slice(1, i), rest: s.slice(i + 1) }; }
  if (q === "[" || q === "{") {
    const out = q === "[" ? [] : {}, close = q === "[" ? "]" : "}", gap = (x) => x.replace(/^(?:\s|#[^\n]*|,)+/, "");
    for (s = gap(s.slice(1)); s[0] !== close;) {
      if (!s) throw new Error("not closed");
      let key;
      if (q === "{") { const m = s.match(/^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+)\s*=/); if (!m) throw new Error("key"); key = bare(m[1]); s = s.slice(m[0].length); }
      const r = value(s);
      if (q === "[") out.push(r.v); else out[key] = r.v;
      s = gap(r.rest);
    }
    return { v: out, rest: s.slice(1) };
  }
  const m = s.match(/^[^\s,\]}#]+/);
  if (!m) throw new Error("value");
  return { v: m[0] === "true" ? true : m[0] === "false" ? false : Number.isFinite(Number(m[0])) ? Number(m[0]) : m[0], rest: s.slice(m[0].length) };
}
const bare = (k) => (k[0] === '"' ? JSON.parse(k) : k[0] === "'" ? k.slice(1, -1) : k);
const parts = (h) => [...h.matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+/g)].map((m) => bare(m[0]));

// The tables under `mcp_servers`: [mcp_servers.name], [mcp_servers.name.env] and [[mcp_servers]].
export function tomlServers(text) {
  const out = [], named = new Map();
  let at = null;
  for (let i = 0; i < text.length;) {
    const nl = text.indexOf("\n", i), end = nl < 0 ? text.length : nl, line = text.slice(i, end), h = line.match(/^\s*(\[\[?)\s*(.+?)\s*\]\]?\s*(?:#.*)?$/);
    if (h) {
      const [root, name, ...sub] = parts(h[2]);
      at = null;
      if (root === "mcp_servers" && h[1] === "[[" && !name) out.push((at = {}));
      else if (root === "mcp_servers" && name !== undefined) {
        const of = out.length && !named.size ? [name, ...sub] : sub; // under [[mcp_servers]], or under a named one
        let t = out.length && !named.size ? out.at(-1) : named.get(name);
        if (!t) named.set(name, (t = { name }));
        for (const k of of) t = t[k] && typeof t[k] === "object" ? t[k] : (t[k] = {});
        at = t;
      }
    } else if (at) {
      const m = line.match(/^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+)\s*=/);
      if (m) try { const from = text.slice(i + m[0].length), r = value(from); at[bare(m[1])] = r.v; const used = text.length - r.rest.length, next = text.indexOf("\n", used); i = next < 0 ? text.length : next + 1; continue; } catch { /* not a value this reads */ }
    }
    i = end + 1;
  }
  return [...named.values(), ...out];
}

// ---------- the servers ----------

// What a CLI wrote about a server, in one form. null: turned off, or in a form Brighella cannot use.
function usable(name, raw) {
  if (!raw || raw.enabled === false || raw.disabled === true || typeof name !== "string" || !name) return null;
  const x = filled(raw), t = x.transport && typeof x.transport === "object" ? x.transport : x, [first, ...more] = Array.isArray(t.command) ? t.command : [t.command];
  if (typeof first === "string" && first) return { name, command: first, args: [...more, ...(Array.isArray(t.args) ? t.args : [])].map(String), env: strings(t.env), cwd: typeof t.cwd === "string" && isAbsolute(t.cwd) && existsSync(t.cwd) ? t.cwd : undefined };
  const url = t.url || t.serverUrl || t.httpUrl;
  if (typeof url !== "string" || !/^https?:\/\//.test(url) || t.type === "sse" || t.transport === "sse") return null;
  const env = t.bearer_token_env_var && process.env[t.bearer_token_env_var], named = Object.entries(t.env_http_headers || {}).filter(([, k]) => process.env[k]).map(([h, k]) => [h, process.env[k]]);
  return { name, url, headers: { ...strings(t.http_headers || t.headers), ...Object.fromEntries(named), ...(env ? { Authorization: `Bearer ${env}` } : {}) } };
}
// Brighella itself would start agents that start agents.
const isSelf = (s) => [s.name, s.command, ...(s.args || [])].some((x) => /(^|[\\/:])brighella(\.\w+)?(@[\w.-]+)?$/i.test(x || ""));

function said(bin, args, ms = 60_000) {
  return new Promise((ok) => {
    let text = "";
    try {
      const c = spawnBin(bin, args, { cwd: homedir(), stdio: ["ignore", "pipe", "ignore"], timeout: ms });
      c.stdout.setEncoding("utf8").on("data", (d) => (text += d));
      c.on("error", () => ok(""));
      c.on("close", () => ok(text));
    } catch { ok(""); }
  });
}
const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };

// The name of a server in Claude Code's tools: mcp__<name>__<tool>.
export const claudePrefix = (name) => `mcp__${name.replace(/[^\w-]/g, "_")}`;
export function claudeList(text) {
  return text.split("\n").map((l) => l.match(/^(\S.*?): (?:.* )?- (\S) (.+)$/)).filter(Boolean).map(([, name, mark, state]) => ({ name, ok: mark === "\u2714" || mark === "\u2713", state: state.split(" \u2014 ")[0].trim() }));
}

const RECIPES = {
  claude: async (bin) => {
    // Those with a command or a key of their own can be used by any AI. The others are signed in to
    // through Claude Code, which keeps that sign-in: Claude alone can use them.
    const own = Object.entries(json(process.env.CLAUDE_CONFIG_DIR ? join(claudeHome(), ".claude.json") : home(".claude.json")).mcpServers || {}).map(([n, x]) => usable(n, x)).filter((s) => s && (s.command || Object.keys(s.headers).length));
    const names = new Set(own.map((s) => s.name));
    return [...own, ...claudeList(await said(bin, ["mcp", "list"], 90_000)).filter((s) => !names.has(s.name)).map((s) => ({ name: s.name, claude: true, ...(s.ok ? {} : { off: s.state }) }))];
  },
  codex: async (bin) => (parsed(await said(bin, ["mcp", "list", "--json"])) || []).map((x) => usable(x.name, x)),
  gemini: async () => Object.entries(json(home(".gemini", "config", "mcp_config.json")).mcpServers || {}).map(([n, x]) => usable(n, x)),
  mistral: async () => tomlServers(read(join(process.env.VIBE_HOME_USER || home(".vibe"), "config.toml"))).map((x) => usable(x.name, x)),
  grok: async () => tomlServers(read(join(process.env.GROK_HOME || home(".grok"), "config.toml"))).map((x) => usable(x.name, x)),
  copilot: async () => Object.entries(json(join(process.env.COPILOT_HOME || home(".copilot"), "mcp-config.json")).mcpServers || {}).map(([n, x]) => usable(n, x)),
};

// clis: [{ id, label, bin }]. Two CLIs with the same server give it once.
export async function servers(clis) {
  const lists = await Promise.all(clis.map(async (c) => { try { return (await RECIPES[c.id]?.(c.bin)) || []; } catch { return []; } }));
  const out = [], seen = new Set();
  // Every server Claude Code has, also those left out below: what was not ticked is refused to it by name.
  out.claude = [...new Set((lists[clis.findIndex((c) => c.id === "claude")] || []).filter(Boolean).map((s) => s.name))];
  lists.forEach((l, i) => {
    for (const s of l) {
      if (!s || isSelf(s)) continue;
      const same = s.claude ? `claude ${s.name}` : JSON.stringify([s.command, s.args, s.url]);
      if (seen.has(same)) continue;
      seen.add(same);
      out.push({ ...s, id: `${clis[i].id}:${s.name}`, from: clis[i].label });
    }
  });
  return out;
}

// ---------- the skills ----------

const SKIP = new Set(["node_modules", ".git"]);
function skillFiles(root, out, depth = 0) {
  let l;
  try { l = readdirSync(root, { withFileTypes: true }); } catch { return; }
  if (l.some((e) => e.name === "SKILL.md")) { out.push(root); return; }
  if (depth < 6) for (const e of l) { if (out.length > 2_000) return; if (!SKIP.has(e.name) && (e.isDirectory() || (e.isSymbolicLink() && isDir(join(root, e.name))))) skillFiles(join(root, e.name), out, depth + 1); }
}
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export function frontmatter(text) {
  const m = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/), out = {};
  let key = null;
  for (const l of (m?.[1] || "").split(/\r?\n/)) {
    const k = l.match(/^([\w-]+):\s*(.*)$/);
    if (k) { key = k[1]; out[key] = /^[|>][+-]?$/.test(k[2]) ? "" : k[2].trim(); } else if (key && /^\s+\S/.test(l)) out[key] = `${out[key]} ${l.trim()}`.trim();
  }
  for (const k in out) { const v = out[k]; if (/^".*"$/.test(v)) try { out[k] = JSON.parse(v); } catch { out[k] = v.slice(1, -1); } else if (/^'.*'$/.test(v)) out[k] = v.slice(1, -1).replace(/''/g, "'"); }
  return out;
}

// Those of the CLIs and of the Claude Code plugins that are on. Those of a project are left out: they
// come with the project, not from the user.
export function skills() {
  const c = claudeHome(), on = json(join(c, "settings.json")).enabledPlugins || {}, plugins = json(join(c, "plugins", "installed_plugins.json")).plugins || {};
  const roots = [[join(c, "skills")], ...Object.entries(plugins).filter(([k]) => on[k]).map(([k, v]) => [v?.[0]?.installPath && join(v[0].installPath, "skills"), k.split("@")[0]]),
    ...[join(process.env.CODEX_HOME || home(".codex"), "skills"), home(".agents", "skills"), join(process.env.COPILOT_HOME || home(".copilot"), "skills"), home(".vibe", "skills"), join(process.env.GROK_HOME || home(".grok"), "skills"), home(".gemini", "skills"), home(".gemini", "config", "skills")].map((r) => [r])];
  const out = new Map();
  for (const [root, plugin] of roots) {
    if (!root) continue;
    const dirs = [];
    skillFiles(root, dirs);
    for (const dir of dirs) {
      const f = frontmatter(read(join(dir, "SKILL.md")).slice(0, 20_000)), name = `${plugin ? `${plugin}:` : ""}${String(f.name || basename(dir)).slice(0, 100)}`;
      if (!out.has(name)) out.set(name, { name, description: String(f.description || "").slice(0, 1_500), dir });
    }
  }
  return [...out.values()];
}

// A file of a skill, and nothing outside its folder.
export function skillFile(skill, file = "SKILL.md", refused = () => false) {
  const dir = realpathSync(skill.dir), wanted = resolve(dir, file);
  if (!existsSync(wanted)) throw new Error(`no file ${file} in this skill`);
  const f = realpathSync(wanted), r = relative(dir, f);
  if (!r || r.startsWith("..") || isAbsolute(r)) throw new Error("this file is not in the skill");
  if (refused(f) || refused(wanted)) throw new Error("this file is protected");
  if (!statSync(f).isFile() || statSync(f).size > 300_000) throw new Error("this file is too large, or is a folder");
  return readFileSync(f, "utf8");
}
export function skillContents(skill, out = [], dir = skill.dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) { if (out.length >= 100) break; const p = join(dir, e.name); if (e.isDirectory() && !SKIP.has(e.name)) skillContents(skill, out, p); else if (e.isFile()) out.push(relative(skill.dir, p).replace(/\\/g, "/")); }
  return out;
}
