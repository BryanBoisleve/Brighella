// MCP server over stdio (one JSON-RPC message per line). Exposes agent tools, plus ask_all,
// ask_swarm, ask_team, review_job, list_jobs and get_job.
import { createInterface } from "node:readline";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BY_TOOL } from "./agents/index.mjs";
import { prepare, start, getJob, pruneJobs, pruneCalls, cancelAll, listJobs, formatJobList, UserError, agentBin, reviewPrompt, LEVELS } from "./run.mjs";
import { panel, swarm } from "./group.mjs";
import { team, MODES } from "./team.mjs";
import { pruneWorktrees } from "./worktree.mjs";
import { effective, AGENTS } from "./config.mjs";
import { releaseAllLocks, pruneSessions, pidAlive, activeLocks } from "./lock.mjs";
import { killAll, anyRunning, depth } from "./proc.mjs";
import { spawnedDir, VERSION, privateState } from "./paths.mjs";
import { log } from "./log.mjs";

export const ADAPTERS = BY_TOOL;
// Tools every server adds to the agent tools it exposes.
export const GROUP_TOOLS = ["ask_all", "ask_swarm", "ask_team", "review_job", "list_jobs", "get_job"];

const isolation = {
  patch: { type: "boolean", description: "Edit a throwaway copy and return the diff, saved as a patch file. Your folder is never touched." },
  worktree: { type: "boolean", description: "Git repos only: edit a separate worktree on branch brighella/<job>." },
  review_by: { type: "string", enum: AGENTS, description: "Have this agent review the diff, read-only." },
  fallback: { type: "array", items: { type: "string", enum: AGENTS }, description: "Agents to try, in order, on a quota error." },
};
const role = { type: "string", description: "Ready-made brief: reviewer, security, tester, skeptic, architect, simplifier, debugger, teacher, or the user's own." };
const level = { type: "string", enum: LEVELS, description: "How hard the task is; sets the model and effort. See the server instructions." };
function agentTool(adapter) {
  return {
      name: adapter.tool,
      description: adapter.description,
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: `Full instructions for ${adapter.label}.` },
          cwd: { type: "string", description: "Absolute path of the working folder." },
          write: { type: "boolean", description: "Allow editing files inside cwd (default false, also when continuing a session)." },
          level, role,
          web_search: { type: "boolean", description: "Allow web search (default false)." },
          session_id: { type: "string", description: `Continue an earlier ${adapter.label} session.` },
          timeout_s: { type: "number", description: "Time limit in seconds, lock wait included (default and cap from settings)." },
          background: { type: "boolean", description: "Return a job_id at once and run in the background; read the result with get_job." },
          ...isolation,
          ...adapter.extraSchema,
        },
        required: ["prompt", "cwd", "level"],
      },
  };
}

function reviewTool(adapters) {
  return {
    name: "review_job",
    description: "Have an agent review, read-only, the changes a write call made (its diff against the checkpoint taken before it), before you keep them. " +
      "By default the reviewer is a different agent from the author, when there is one. The answer starts with KEEP, FIX or DISCARD, then the problems with file:line.",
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
  const labels = adapters.map((a) => a.label).join(", ");
  const ids = adapters.map((a) => a.id);
  return [
    ...adapters.map(agentTool),
    {
      name: "ask_all",
      description: `Second opinions in parallel: the same question to several agents at once (${labels}), read-only. ` +
        "Answers come back side by side, one section per agent, with their session ids. Use it for reviews, design questions and " +
        "anything where a second model family helps; then compare the answers and check each claim against the code.",
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "The question, the same for every agent." },
          cwd: { type: "string", description: "Absolute path of the working folder." },
          agents: { type: "array", items: { type: "string", enum: [...ids, ...adapters.map((a) => a.tool)] }, description: `Agents to ask, by id or tool name (default: every available one, ${ids.join(", ")}).` },
          level, role,
          effort: { type: "string", description: "Reasoning effort, used by the agents that accept it." },
          web_search: { type: "boolean", description: "Allow web search (default false)." },
          timeout_s: { type: "number", description: "Time limit per agent, in seconds." },
          background: { type: "boolean", description: "Return a job_id at once; read the result with get_job." },
        },
        required: ["prompt", "cwd", "level"],
      },
    },
    {
      name: "ask_swarm",
      description: `Run several tasks in parallel, each with its own agent (${ids.join(", ")}), folder and prompt, at most max_parallel at once. ` +
        "Read-only unless a task sets write, patch or worktree. Write tasks in the same git repo get their own worktree so they never wait for each other. " +
        "Returns one section per task. Runs in the background when there are more tasks than max_parallel: read it with get_job.",
      inputSchema: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                agent: { type: "string", enum: ids },
                prompt: { type: "string" },
                cwd: { type: "string", description: "Absolute path." },
                label: { type: "string", description: "Short name for the task." },
                level: { type: "string", enum: LEVELS }, role: { type: "string" }, model: { type: "string" },
                write: { type: "boolean" }, patch: { type: "boolean" }, worktree: { type: "boolean" },
                review_by: { type: "string", enum: AGENTS },
                effort: { type: "string" }, web_search: { type: "boolean" }, timeout_s: { type: "number" },
              },
              required: ["agent", "prompt", "cwd", "level"],
            },
          },
          max_parallel: { type: "number", description: "Most tasks at once (capped by the max_parallel setting)." },
          timeout_s: { type: "number", description: "Default time limit per task, in seconds." },
          background: { type: "boolean", description: "Return a job_id at once (default: when tasks outnumber max_parallel)." },
        },
        required: ["tasks"],
      },
    },
    {
      name: "ask_team",
      description: "Several agents on the same question, together. mode=race: all start at once, the first good answer wins and the others are stopped (with patch=true, the first diff). " +
        "mode=debate: each answers, then reads the others and says what it keeps or changes; for hard decisions, costs agents x rounds calls. Never edits your folder. For separate answers side by side, use ask_all.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: MODES },
          prompt: { type: "string", description: "The question or task, the same for every agent." },
          cwd: { type: "string", description: "Absolute path of the working folder." },
          agents: { type: "array", items: { type: "string", enum: ids }, description: "At least two (default: every available one)." },
          rounds: { type: "number", description: "debate: 2 (default) or 3." },
          patch: { type: "boolean", description: "race: each agent edits its own throwaway copy." },
          level, role, effort: { type: "string" }, web_search: { type: "boolean" },
          timeout_s: { type: "number", description: "Time limit of each call, in seconds." },
          background: { type: "boolean", description: "Return a job_id at once; read the result with get_job." },
        },
        required: ["mode", "prompt", "cwd", "level"],
      },
    },
    reviewTool(adapters),
    {
      name: "list_jobs",
      description: "Recent and running Brighella jobs of every conversation on this machine: id, status, agent, mode, duration, last step. Use get_job to read or cancel one.",
      inputSchema: { type: "object", properties: { limit: { type: "number", description: "How many jobs (default 20)." } } },
    },
    {
      name: "get_job",
      description: `Status or result of a job (${labels}, ask_all, ask_team or swarm): wait for a background job (wait_s), read the rest of a long answer (offset), or cancel a running job (cancel=true).`,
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

const INSTRUCTIONS = [
  "Brighella lets you hand work to other coding agents (other model families) on the user's own logins.",
  "- ask_<agent>: one task or question. Read-only by default. write=true edits the folder (locked, checkpointed, undo command returned);",
  "  patch=true edits a throwaway copy and returns a diff to apply; worktree=true edits a separate git worktree and branch.",
  "  review_by=<agent> sends the resulting diff to another agent for review; fallback=[...] retries elsewhere on quota errors.",
  "- ask_all: the same question to several agents at once, for second opinions. Weigh the answers against the code yourself.",
  "- ask_team: mode=race for the fastest good answer, mode=debate when agents should answer each other.",
  "- level, on every call, picks the model and effort. Choose it for each task, do not use the same one everywhere:",
  "  quick = lookups, simple questions, mechanical edits; standard = ordinary coding, tests, everyday reviews;",
  "  deep = hard bugs, security, architecture, reviews before a release (uses more of the user's quota). model or effort override it: only when the user asks for one.",
  "- role=<name> on any ask tool puts a ready-made brief before the prompt (reviewer, security, tester, skeptic...).",
  "- review_job: have another agent review, read-only, what an earlier write, patch or worktree job changed (verdict KEEP, FIX or DISCARD).",
  "- ask_swarm: several independent tasks in parallel. Long swarms run in the background: poll get_job with wait_s.",
  "- list_jobs / get_job: follow, read and cancel jobs. The user can also watch them with `brighella watch`.",
  "Prefer patch=true or review_by when the change matters; never pass secrets in prompts.",
].join("\n");

function housekeeping() {
  privateState();
  pruneCalls();
  try {
    const { values } = effective(null);
    pruneJobs(values.retention_days);
    pruneSessions(values.retention_days);
    pruneWorktrees(values.retention_days);
    activeLocks({ clean: true });
    for (const f of readdirSync(spawnedDir())) if (!pidAlive(Number(f))) rmSync(join(spawnedDir(), f), { force: true });
  } catch { /* nothing to clean */ }
}

// Which agent tools to publish. `self` (the master CLI's own agent id): every other agent installed
// right now, so a CLI installed later shows up at the master's next start without a new setup.
// `expose`: a fixed comma-separated list, e.g. "ask_codex,ask_gemini" (group tools are always added).
export function exposedTools({ self, expose }) {
  if (self) {
    if (!Object.values(ADAPTERS).some((a) => a.id === self)) return null;
    return Object.values(ADAPTERS).filter((a) => a.id !== self && agentBin(a)).map((a) => a.tool);
  }
  return String(expose || "").split(",").map((x) => x.trim()).filter((x) => x && !GROUP_TOOLS.includes(x));
}

export function serve(opts = {}) {
  const { self, expose } = typeof opts === "string" ? { expose: opts } : opts;
  const names = exposedTools({ self, expose });
  if (names && self && !names.length) log("error", { event: "no-agent", self, message: "no other agent installed" });
  const adapters = (names || []).map((n) => ADAPTERS[n]);
  if (!names || (!self && !names.length) || adapters.some((a) => !a) || new Set(names).size !== names.length) {
    process.stderr.write(`usage: brighella serve --self claude|codex|gemini, or --expose <tools> from ${Object.keys(ADAPTERS).join(", ")}\n`);
    process.exit(2);
  }
  const byTool = Object.fromEntries(adapters.map((a) => [a.tool, a]));
  // Read on every tools/list: an agent turned off in the settings disappears at the next start.
  const enabledAdapters = () => adapters.filter((a) => effective(a.id).values.enabled);
  const currentTools = () => toolList(enabledAdapters());
  housekeeping();
  depth(); // walk the process tree once, before the first call

  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  const inflight = new Map(); // request id -> job
  const cancelled = new Set();

  // The folders stay locked until the agents have really stopped. An agent that ignores the first
  // signal is killed after 3 s.
  let closing = false;
  const shutdown = async (code) => {
    if (closing) return;
    closing = true;
    cancelAll(); killAll();
    for (const t0 = Date.now(); anyRunning() && Date.now() - t0 < 3000;) await new Promise((r) => setTimeout(r, 50));
    if (anyRunning()) { killAll("SIGKILL"); await new Promise((r) => setTimeout(r, 200)); }
    await new Promise((r) => setTimeout(r, 100)); // jobs write their last state
    releaseAllLocks();
    process.exit(code);
  };
  process.on("exit", () => { if (anyRunning()) killAll("SIGKILL"); releaseAllLocks(); });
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
    if (params.name === "review_job") {
      const { prompt, cwd, author } = reviewPrompt(a.job_id, a.focus);
      const live = enabledAdapters();
      const reviewer = a.reviewer ? (byTool[a.reviewer] || adapters.find((x) => x.id === a.reviewer)) : (live.find((x) => x.id !== author) || live[0]);
      if (!reviewer) throw new UserError(`review_job: unknown reviewer ${a.reviewer} (available: ${live.map((x) => x.tool).join(", ")})`);
      const p = prepare(reviewer, { prompt, cwd, level: a.level, timeout_s: a.timeout_s });
      const job = start(p, { onProgress });
      inflight.set(id, job);
      try { return `Review by ${reviewer.label} of job ${a.job_id} (written by ${author}):\n\n${await job.done}`; } finally { inflight.delete(id); }
    }
    if (params.name === "list_jobs") return formatJobList(listJobs({ limit: Math.min(Math.max(Number(a.limit) || 20, 1), 200) }));
    if (params.name === "ask_team") {
      const g = team(adapters, a, { onProgress: a.background ? undefined : onProgress });
      if (a.background) return `Started ${a.mode} job ${g.id} in the background. Read it with get_job job_id="${g.id}" (wait_s to wait, cancel=true to stop), or follow it with \`brighella watch\`.`;
      inflight.set(id, g);
      try { return await g.done; } finally { inflight.delete(id); }
    }
    if (params.name === "ask_all" || params.name === "ask_swarm") {
      const isSwarm = params.name === "ask_swarm";
      if (!isSwarm && a.write) throw new UserError("ask_all is read-only: use ask_<agent> with write=true (or patch=true) to let one agent edit files.");
      const { values } = effective(null);
      const bg = a.background ?? (isSwarm && Array.isArray(a.tasks) && a.tasks.length > Math.min(Number(a.max_parallel) || values.max_parallel, values.max_parallel));
      const g = (isSwarm ? swarm : panel)(adapters, { ...a, background: bg }, { onProgress: bg ? undefined : onProgress });
      if (bg) return `Started ${isSwarm ? "swarm" : "ask_all"} job ${g.id} in the background${isSwarm ? ` (${a.tasks.length} tasks)` : ""}. Read it with get_job job_id="${g.id}" (wait_s to wait, cancel=true to stop), or follow it with \`brighella watch\`.`;
      inflight.set(id, g);
      try { return await g.done; } finally { inflight.delete(id); }
    }
    const adapter = byTool[params.name];
    if (!effective(adapter.id).values.enabled) throw new UserError(`${adapter.label} is turned off (enabled=false). Turn it on with \`brighella config set ${adapter.id}.enabled true\`.`);
    const p = prepare(adapter, a);
    const job = start(p, { onProgress: p.background ? undefined : onProgress });
    if (p.background) return `Started ${adapter.label} job ${job.id} in the background. Read it with get_job job_id="${job.id}" (wait_s to wait, cancel=true to stop).`;
    inflight.set(id, job);
    try { return await job.done; } finally { inflight.delete(id); }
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
          instructions: INSTRUCTIONS,
        } });
      }
      if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
      if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: currentTools() } });
      if (method === "tools/call") {
        if (!toolList(adapters).some((t) => t.name === params?.name)) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${params?.name}` } });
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
    handle(msg).catch((e) => log("error", { event: "handle", message: String(e?.message || e).slice(0, 300) }));
  });
  rl.on("close", () => shutdown(0)); // the client is gone: stop agents, free locks
}
