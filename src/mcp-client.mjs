// A small MCP client: one of the user's own servers, started or reached for a message of the chat.
import { depth, killTree, spawnBin, which } from "./proc.mjs";
import { VERSION } from "./paths.mjs";

const PROTOCOL = "2025-06-18", START_MS = 40_000, CALL_MS = 600_000, MOST = 20_000_000;

// The messages of an event stream, or the one of a plain answer, until f says it has what it wants.
async function readAnswer(res, f) {
  let text = "", size = 0;
  const stream = /event-stream/.test(res.headers.get("content-type") || ""), decoder = new TextDecoder();
  for await (const chunk of res.body) {
    if ((size += chunk.length) > MOST) throw new Error("the answer is too long");
    text += decoder.decode(chunk, { stream: true });
    if (!stream) continue;
    const events = text.replace(/\r\n?/g, "\n").split("\n\n");
    text = events.pop();
    for (const e of events) { const data = e.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n"); const m = data && JSON.parse(data); if (m && typeof m === "object" && f(m)) return; }
  }
  if (!stream && text.trim()) for (const m of [JSON.parse(text)].flat()) if (m && typeof m === "object" && f(m)) return;
}

function overHttp(s) {
  let session = null, version = null;
  const off = new AbortController();
  return {
    async ask(m, ms) {
      const res = await fetch(s.url, {
        method: "POST", redirect: "manual", signal: AbortSignal.any([off.signal, AbortSignal.timeout(ms)]), body: JSON.stringify(m),
        headers: { ...s.headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}), ...(version ? { "mcp-protocol-version": version } : {}) },
      });
      session = res.headers.get("mcp-session-id") || session;
      if (!res.ok) { await res.body?.cancel(); throw new Error(res.status === 401 || res.status === 403 ? "it asks for a sign-in" : `it answered ${res.status}`); }
      if (m.id === undefined) { await res.body?.cancel(); return null; }
      let got = null;
      await readAnswer(res, (x) => { if (x.id !== m.id || x.method) return false; got = x; return true; });
      if (m.method === "initialize") version = got?.result?.protocolVersion || null;
      return got;
    },
    close: () => off.abort(),
  };
}

function overStdio(s, cwd) {
  const bin = which(s.command, undefined, { env: { ...process.env, ...s.env } });
  if (!bin) throw new Error(`${s.command} is not found`);
  // One more level: a server that starts agents of its own is stopped by the usual guard.
  const env = { ...process.env, ...s.env, BRIGHELLA_DEPTH: String(depth() + 1) };
  const c = spawnBin(bin, s.args || [], { cwd: s.cwd || cwd, env, stdio: ["pipe", "pipe", "ignore"], detached: process.platform !== "win32" });
  const waiting = new Map();
  let text = "", dead = null;
  const end = (why) => { dead ||= why; for (const w of waiting.values()) w.no(new Error(dead)); waiting.clear(); };
  c.on("error", (e) => end(e.message));
  c.on("close", () => end("it stopped"));
  c.stdin.on("error", () => {});
  c.stdout.setEncoding("utf8").on("data", (d) => {
    const lines = (text += d).split("\n");
    text = lines.pop();
    if (text.length > MOST) { end("its answer is too long"); killTree(c, "SIGTERM"); }
    for (const l of lines) {
      let m;
      try { m = JSON.parse(l); } catch { continue; }
      if (!m || typeof m !== "object") continue;
      if (m.method && m.id !== undefined) c.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, ...(m.method === "ping" ? { result: {} } : { error: { code: -32601, message: "not offered here" } }) })}\n`);
      else if (waiting.has(m.id)) { waiting.get(m.id).ok(m); waiting.delete(m.id); }
    }
  });
  return {
    ask: (m, ms) => new Promise((ok, no) => {
      if (dead) return no(new Error(dead));
      if (m.id !== undefined) {
        const timer = setTimeout(() => { waiting.delete(m.id); no(new Error("it did not answer in time")); }, ms);
        waiting.set(m.id, { ok: (x) => { clearTimeout(timer); ok(x); }, no: (e) => { clearTimeout(timer); no(e); } });
      }
      c.stdin.write(`${JSON.stringify(m)}\n`);
      if (m.id === undefined) ok(null);
    }),
    close: () => { end("closed"); c.stdin.end(); if (c.pid) { killTree(c, "SIGTERM"); setTimeout(() => { if (c.exitCode === null && c.signalCode === null) killTree(c, "SIGKILL"); }, 3_000).unref(); } },
  };
}

// s: { url, headers } or { command, args, env, cwd }
// off: ends it at any time, while it starts too.
export async function connect(s, cwd, off) {
  if (off?.aborted) throw new Error("closed");
  const way = s.url ? overHttp(s) : overStdio(s, cwd);
  off?.addEventListener("abort", way.close, { once: true });
  let n = 0;
  const ask = async (method, params, ms) => {
    const m = await way.ask({ jsonrpc: "2.0", id: ++n, method, params }, ms);
    if (!m) throw new Error("it gave no answer");
    if (m.error) throw new Error(m.error.message || "it refused");
    return m.result || {};
  };
  try {
    await ask("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "brighella", version: VERSION } }, START_MS);
    await way.ask({ jsonrpc: "2.0", method: "notifications/initialized" }, START_MS);
    const tools = [], seen = new Set();
    for (let cursor; ;) {
      const r = await ask("tools/list", cursor ? { cursor } : {}, START_MS);
      if (Array.isArray(r.tools)) tools.push(...r.tools.filter((t) => typeof t?.name === "string"));
      cursor = r.nextCursor;
      if (!cursor || seen.has(cursor) || seen.size >= 50) break;
      seen.add(cursor);
    }
    return { tools, call: (name, args) => ask("tools/call", { name, arguments: args || {} }, CALL_MS) };
  } catch (e) { way.close(); throw e; }
}
