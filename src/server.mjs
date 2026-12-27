// MCP server over stdio (one JSON-RPC message per line). Exposes one agent tool plus get_job.
import { createInterface } from "node:readline";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import codex from "./agents/codex.mjs";
import claude from "./agents/claude.mjs";
import gemini from "./agents/gemini.mjs";
import { prepare, start, getJob, pruneJobs, cancelAll, UserError, agentBin, reviewPrompt } from "./run.mjs";
import { effective } from "./config.mjs";
import { releaseAllLocks, pruneSessions, pidAlive, activeLocks } from "./lock.mjs";
import { killAll, depth } from "./proc.mjs";
import { spawnedDir, VERSION } from "./paths.mjs";
import { log } from "./log.mjs";

export const ADAPTERS = { ask_codex: codex, ask_claude: claude, ask_gemini: gemini };

function agentTool(adapter) {
  return {
      name: adapter.tool,
      description: adapter.description,
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: `Full instructions for ${adapter.label}.` },
          cwd: { type: "string", description: "Absolute path of the working folder." },
          write: { type: "boolean", description: "Allow editing files inside cwd (default false)." },
          web_search: { type: "boolean", description: "Allow web search (default false)." },
          session_id: { type: "string", description: `Continue an earlier ${adapter.label} session.` },
          timeout_s: { type: "number", description: "Time limit in seconds, lock wait included (default and cap from settings)." },
          background: { type: "boolean", description: "Return a job_id at once and run in the background; read the result with get_job." },
          ...adapter.extraSchema,
        },
        required: ["prompt", "cwd"],
      },
  };
}

function askAllTool(adapters) {
  return {
    name: "ask_all",
    description: `Ask the same question to several agents at once (${adapters.map((a) => a.label).join(", ")}), in parallel and read-only, ` +
      "to compare their answers or look for a consensus. Returns one section per agent, each with its session_id to follow up with ask_<agent>.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The question, the same for every agent." },
        cwd: { type: "string", description: "Absolute path of the working folder." },
        agents: { type: "array", items: { type: "string", enum: adapters.map((a) => a.tool) }, description: "Which agents (default: all of them)." },
        web_search: { type: "boolean", description: "Allow web search (default false)." },
        timeout_s: { type: "number", description: "Time limit per agent, in seconds." },
      },
      required: ["prompt", "cwd"],
    },
  };
}

function reviewTool(adapters) {
  return {
    name: "review_job",
    description: "Have an agent review, read-only, the changes a write call made (its diff against the checkpoint taken before it), before you keep them. " +
      "By default the reviewer is a different agent from the author. The answer starts with KEEP, FIX or DISCARD, then the problems with file:line.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "job_id of the write call to review (from its answer footer)." },
        reviewer: { type: "string", enum: adapters.map((a) => a.tool), description: "Which agent reviews (default: one that is not the author)." },
        focus: { type: "string", description: "What to look at first, e.g. security, tests, the API contract." },
        timeout_s: { type: "number", description: "Time limit in seconds." },
      },
      required: ["job_id"],
    },
  };
}

function toolList(adapters) {
  const labels = adapters.map((a) => a.label).join(" or ");
  return [
    ...adapters.map(agentTool),
    ...(adapters.length >= 2 ? [askAllTool(adapters)] : []),
    reviewTool(adapters),
    {
      name: "get_job",
      description: `Status or result of a ${labels} job: wait for a background job (wait_s), read the rest of a long answer (offset), or cancel a running job (cancel=true).`,
      inputSchema: {
        type: "object",
        properties: {
          job_id: { type: "string", description: "The job_id returned by the call." },
          wait_s: { type: "number", description: "Wait up to this many seconds for a running job (max 540)." },
          offset: { type: "number", description: "Character offset to read the answer from." },
          cancel: { type: "boolean", description: "Cancel the running job." },
        },
        required: ["job_id"],
      },
    },
  ];
}

function housekeeping() {
  try {
    const { values } = effective(null);
    pruneJobs(values.retention_days);
    pruneSessions(values.retention_days);
    activeLocks({ clean: true });
    for (const f of readdirSync(spawnedDir())) if (!pidAlive(Number(f))) rmSync(join(spawnedDir(), f), { force: true });
  } catch { /* nothing to clean */ }
}

// Which tools to publish. `self` (the master CLI's own agent id): every other agent installed
// right now, so a CLI installed later shows up at the master's next start without a new setup.
// `expose`: a fixed comma-separated list, e.g. "ask_codex,ask_gemini".
export function exposedTools({ self, expose }) {
  if (self) {
    if (!Object.values(ADAPTERS).some((a) => a.id === self)) return null;
    return Object.values(ADAPTERS).filter((a) => a.id !== self && agentBin(a)).map((a) => a.tool);
  }
  return String(expose || "").split(",").map((x) => x.trim()).filter(Boolean);
}

export function serve({ self, expose } = {}) {
  const names = exposedTools({ self, expose });
  if (names && self && !names.length) log("error", { event: "no-agent", self, message: "no other agent installed" });
  if (!names || (!self && !names.length) || names.some((n) => !ADAPTERS[n]) || new Set(names).size !== names.length) {
    process.stderr.write(`usage: brighella serve --self claude|codex|gemini, or --expose <tools> from ${Object.keys(ADAPTERS).join(", ")}\n`);
    process.exit(2);
  }
  const adapters = names.map((n) => ADAPTERS[n]);
  const byTool = Object.fromEntries(adapters.map((a) => [a.tool, a]));
  const tools = toolList(adapters);
  housekeeping();
  depth(); // walk the process tree once, before the first call

  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  const inflight = new Map(); // request id -> job
  const cancelled = new Set();

  const shutdown = (code) => { cancelAll(); killAll(); releaseAllLocks(); setTimeout(() => process.exit(code), 200).unref(); };
  process.on("exit", () => { killAll(); releaseAllLocks(); });
  const signals = process.platform === "win32" ? ["SIGINT", "SIGBREAK", "SIGHUP"] : ["SIGTERM", "SIGINT", "SIGHUP"];
  for (const sig of signals) process.on(sig, () => shutdown(128));

  async function callTool(id, params) {
    const a = params.arguments || {};
    const token = params._meta?.progressToken;
    let n = 0, last = 0;
    const onProgress = token === undefined ? undefined : (message) => {
      const now = Date.now();
      if (now - last < 500) return;
      last = now;
      send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++n, message: String(message).slice(0, 300) } });
    };
    if (params.name === "get_job") {
      const { values } = effective(null);
      return getJob(a, values.output_max_chars);
    }
    if (params.name === "ask_all") return askAll(id, a, onProgress);
    if (params.name === "review_job") {
      const { prompt, cwd, author } = reviewPrompt(a.job_id, a.focus);
      const reviewer = a.reviewer ? byTool[a.reviewer] : (adapters.find((x) => x.id !== author) || adapters[0]);
      if (!reviewer) throw new UserError(`review_job: unknown reviewer ${a.reviewer} (available: ${adapters.map((x) => x.tool).join(", ")})`);
      const p = prepare(reviewer, { prompt, cwd, timeout_s: a.timeout_s });
      const job = start(p, { onProgress });
      inflight.set(id, job);
      try { return `Review by ${reviewer.label} of job ${a.job_id} (written by ${author}):\n\n${await job.done}`; } finally { inflight.delete(id); }
    }
    const adapter = byTool[params.name];
    const p = prepare(adapter, a);
    const job = start(p, { onProgress: p.background ? undefined : onProgress });
    if (p.background) return `Started ${adapter.label} job ${job.id} in the background. Read it with get_job job_id="${job.id}" (wait_s to wait, cancel=true to stop).`;
    inflight.set(id, job);
    try { return await job.done; } finally { inflight.delete(id); }
  }

  // ask_all: one read-only job per agent, in parallel; an agent's failure stays in its section.
  async function askAll(id, a, onProgress) {
    if (a.write) throw new UserError("ask_all is read-only: use ask_<agent> with write=true to let one agent edit files.");
    const names = Array.isArray(a.agents) && a.agents.length ? a.agents : adapters.map((x) => x.tool);
    const chosen = names.map((n) => byTool[n] || adapters.find((x) => x.id === n));
    if (chosen.some((x) => !x)) throw new UserError(`ask_all: unknown agent in ${JSON.stringify(names)} (available: ${adapters.map((x) => x.tool).join(", ")})`);
    const runs = chosen.map((ad) => {
      try {
        const p = prepare(ad, { prompt: a.prompt, cwd: a.cwd, web_search: a.web_search, timeout_s: a.timeout_s });
        const job = start(p, { onProgress: onProgress && ((m) => onProgress(m.startsWith(`${ad.label}:`) ? m : `${ad.label}: ${m}`)) });
        return { ad, job };
      } catch (e) { return { ad, error: e }; }
    });
    inflight.set(id, { cancel: () => runs.forEach((r) => r.job?.cancel()) });
    try {
      const results = await Promise.allSettled(runs.map((r) => (r.job ? r.job.done : Promise.reject(r.error))));
      return results.map((r, i) => `## ${runs[i].ad.label}\n\n${r.status === "fulfilled" ? r.value : `Error: ${r.reason?.message || r.reason}`}`).join("\n\n");
    } finally { inflight.delete(id); }
  }

  async function handle(msg) {
    const { id, method, params } = msg;
    if (method === "notifications/cancelled") {
      const rid = params?.requestId;
      const job = inflight.get(rid);
      if (job) { cancelled.add(rid); job.cancel(); log("info", { event: "cancel", job: job.id }); }
      return;
    }
    if (id === undefined || id === null) return; // other notifications
    try {
      if (method === "initialize") {
        return send({ jsonrpc: "2.0", id, result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "brighella", version: VERSION },
        } });
      }
      if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
      if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
      if (method === "tools/call") {
        if (!tools.some((t) => t.name === params?.name)) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${params?.name}` } });
        try {
          const text = await callTool(id, params);
          if (!cancelled.delete(id)) send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
        } catch (e) {
          if (!(e instanceof UserError)) log("error", { event: "call-error", tool: params.name, message: String(e.message).slice(0, 300) });
          if (!cancelled.delete(id)) send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(e.message || e) }], isError: true } });
        }
        return;
      }
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not supported: ${method}` } });
    } catch (e) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e.message || e) } });
    }
  }

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid JSON" } }); }
    handle(msg);
  });
  rl.on("close", () => shutdown(0)); // the client is gone: stop agents, free locks
}
