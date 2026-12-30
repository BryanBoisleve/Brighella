// MCP server over stdio (one JSON-RPC message per line). Exposes agent tools, plus ask_all,
// ask_swarm, ask_team, review_job, list_jobs and get_job.
import { createInterface } from "node:readline";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BY_TOOL } from "./agents/index.mjs";
import { getJob, pruneJobs, pruneCalls, cancelAll, listJobs, formatJobList, UserError, agentBin, LEVELS } from "./run.mjs";
import { MODES } from "./team.mjs";
import { launch } from "./dispatch.mjs";
import { BUILT_IN } from "./recipes.mjs";
import { KINDS } from "./bench.mjs";
import { pruneWorktrees } from "./worktree.mjs";
import { effective, AGENTS } from "./config.mjs";
import { releaseAllLocks, pruneSessions, pidAlive, activeLocks } from "./lock.mjs";
import { killAll, anyRunning, depth } from "./proc.mjs";
import { spawnedDir, VERSION, privateState } from "./paths.mjs";
import { log } from "./log.mjs";
import { openByItself, openOnRequest, pageForTasks } from "./dashboard.mjs";

export const ADAPTERS = BY_TOOL;
// Tools every server adds to the agent tools it exposes.
export const GROUP_TOOLS = ["ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs", "get_job"];

// Definitions are sent to the model at each conversation: kept short, the explanations are in
// INSTRUCTIONS once, not in every tool.
const str = (description) => ({ type: "string", ...(description ? { description } : {}) });
const bool = (description) => ({ type: "boolean", ...(description ? { description } : {}) });
const num = (description) => ({ type: "number", ...(description ? { description } : {}) });
const list = (description, items = { type: "string" }) => ({ type: "array", items, ...(description ? { description } : {}) });
const CWD = str("Absolute path of the working folder.");
const BACKGROUND = bool("Return a job_id at once; read the result with get_job.");
const role = str("reviewer, security, tester, skeptic, architect, simplifier, debugger, teacher, or the user's own.");
const level = { type: "string", enum: LEVELS };
const agentId = { type: "string", enum: AGENTS };
const common = {
  expect: list("What the result must satisfy; another agent checks it."),
  max_tries: num("With expect."),
  images: list("Absolute paths."),
  short: bool("Return a summary only."),
  preview: bool("Show what would be sent, send nothing."),
};

function agentTool(adapter) {
  return {
    name: adapter.tool,
    description: adapter.description,
    inputSchema: {
      type: "object",
      properties: {
        prompt: str("Full instructions."),
        cwd: CWD,
        level, role,
        write: bool("Edit files inside cwd (default false, also when continuing a session)."),
        patch: bool("Edit a throwaway copy, return the diff."),
        worktree: bool("Edit a separate git worktree and branch."),
        web_search: bool(),
        session_id: str("Continue an earlier session."),
        timeout_s: num(),
        background: BACKGROUND,
        ...(adapter.images ? common : { ...common, images: undefined }),
        review_by: agentId,
        fallback: list("Agents to try on a quota error."),
        wait_on_quota: bool(),
        ...adapter.extraSchema,
      },
      required: ["prompt", "cwd", "level"],
    },
  };
}

function toolList(adapters) {
  const labels = adapters.map((a) => a.label).join(", ");
  const agent = { type: "string", enum: adapters.map((a) => a.id) };
  const orAuto = { type: "string", enum: [...agent.enum, "auto"] };
  return [
    ...adapters.map(agentTool),
    {
      name: "ask_all",
      description: `The same question to several agents in parallel (${labels}), read-only. Use it for second opinions, then compare the answers and check each claim against the code.`,
      inputSchema: {
        type: "object",
        properties: {
          prompt: str(), cwd: CWD,
          agents: list("Default: every available one.", agent),
          level, role, effort: str(), web_search: bool(), images: list(), short: bool(), preview: bool(),
          timeout_s: num("Per agent."), background: BACKGROUND,
        },
        required: ["prompt", "cwd", "level"],
      },
    },
    {
      name: "ask_swarm",
      description: "Several independent tasks in parallel, each with its own agent, folder and prompt. Read-only unless a task sets write, patch or worktree; " +
        "write tasks in the same git repo each get their own worktree. Runs in the background when allow_background is on and tasks outnumber max_parallel.",
      inputSchema: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                agent: orAuto, prompt: str(), cwd: str(), label: str("Short name."), level, role: str(), model: str(),
                write: bool(), patch: bool(), worktree: bool(), review_by: agentId, expect: list(), max_tries: num(), short: bool(),
                effort: str(), web_search: bool(), timeout_s: num(),
              },
              required: ["agent", "prompt", "cwd", "level"],
            },
          },
          max_parallel: num(), timeout_s: num("Per task."), short: bool(), preview: bool(), background: bool(),
        },
        required: ["tasks"],
      },
    },
    {
      name: "ask_team",
      description: "Agents on one task, together, never editing your folder. race: the first good answer wins. debate: they answer each other. " +
        "jury: all answer, then mark each other's answers blind. research: they search the web, one writes a sourced report. relay: steps in order, plan, code, review, in a git worktree.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: MODES },
          prompt: str(), cwd: CWD,
          agents: list("Default: every available one.", agent),
          rounds: num("debate: 2 (default) or 3."),
          patch: bool("race, jury: each agent edits its own copy."),
          steps: list("relay: your own steps, 2 to 6 (default: plan, code, review).", {
            type: "object", properties: { agent: orAuto, prompt: str(), role: str(), level, write: bool(), pause: bool() }, required: ["agent", "prompt"],
          }),
          approve_plan: bool("relay: stop after the first step, for the user to approve it."),
          resume: str("relay: job to go on with, once the user agreed."), note: str("With resume: what they said."),
          level, role, effort: str(), web_search: bool(), images: list(), preview: bool(), timeout_s: num("Per call."), background: BACKGROUND,
        },
        required: ["mode", "prompt", "cwd", "level"],
      },
    },
    {
      name: "ask_auto",
      description: "One task for the agent that did best on the user's own work, by past results. Same options as ask_<agent>.",
      inputSchema: {
        type: "object",
        properties: { prompt: str(), cwd: CWD, level, kind: { type: "string", enum: KINDS }, role: str(), write: bool(), patch: bool(), worktree: bool(), expect: list(), preview: bool(), background: BACKGROUND },
        required: ["prompt", "cwd", "level", "kind"],
      },
    },
    {
      name: "run_recipe",
      description: `Run a saved recipe: ${Object.keys(BUILT_IN).join(", ")}, or one of the user's.`,
      inputSchema: { type: "object", properties: { name: str(), input: str("What it is about."), cwd: CWD, level, background: BACKGROUND, preview: bool() }, required: ["name", "cwd"] },
    },
    {
      name: "review_job",
      description: "Have another agent review, read-only, what an earlier job changed. The answer starts with KEEP, FIX or DISCARD, then the problems with file:line.",
      inputSchema: {
        type: "object",
        properties: { job_id: str(), reviewer: { type: "string", enum: adapters.map((a) => a.tool) }, focus: str("What to look at first."), level, timeout_s: num() },
        required: ["job_id"],
      },
    },
    {
      name: "list_jobs",
      description: "Running and recent jobs of every conversation on this machine.",
      inputSchema: { type: "object", properties: { limit: num("Default 20."), open_page: bool("Open the watch page in the user's browser. Only when they ask to see it.") } },
    },
    {
      name: "get_job",
      description: "Status or result of a job: wait for it (wait_s), read the rest of a long answer (offset), or cancel it.",
      inputSchema: {
        type: "object",
        properties: { job_id: str(), wait_s: num("At most 540."), offset: num("Character to read from."), cancel: bool() },
        required: ["job_id"],
      },
    },
  ];
}

const INSTRUCTIONS = [
  "Brighella lets you hand work to other coding agents (other model families) on the user's own logins.",
  "Which tool:",
  "- ask_<agent>: one task or question. Read-only by default. write=true edits the folder (locked, checkpointed, undo command returned);",
  "  patch=true edits a throwaway copy and returns a diff to apply; worktree=true edits a separate git worktree and branch.",
  "- ask_auto: the same as ask_<agent>, when the user names no agent: past results on their own work choose it, and the answer says why.",
  "- ask_all: the same question to several agents, for second opinions. Weigh the answers against the code yourself.",
  "- ask_team: race for the fastest good answer; debate when agents should answer each other; jury to pick the best of several answers or patches;",
  "  relay for a plan, the code and a review by different agents. approve_plan=true stops after the plan: show it, wait for the user's own answer, then resume.",
  "- ask_swarm: several independent tasks in parallel. run_recipe: a ready-made call, when the user names one or it fits.",
  "- review_job: have another agent review what an earlier job changed. list_jobs / get_job: follow, read and cancel jobs.",
  "On every call, level picks the model and effort. Choose it for each task, do not use the same one everywhere:",
  "- quick = lookups, simple questions, mechanical edits; standard = ordinary coding, tests, everyday reviews;",
  "- deep = hard bugs, security, architecture, reviews before a release (uses more of the user's quota). model or effort override it: only when the user asks for one.",
  "Options:",
  "- expect=[\"...\"]: criteria that can be checked in the files. Another agent checks each one and the author gets another try at what is missing. Tell the user which ones are not met.",
  "- role=<name>: a ready-made brief before the prompt. review_by=<agent>: the diff goes to another agent for review. images=[paths]: screenshots or mockups.",
  "- fallback=[...]: other agents to try on a quota error; wait_on_quota=true (with background=true): wait for the quota instead.",
  "- short=true: a summary, the rest with get_job. preview=true: what would be sent, for the user to approve.",
  "Long work: background=true, then get_job with wait_s. The user can follow, replay and apply jobs on the watch page: list_jobs open_page=true opens it when they ask.",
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
  // Read on every tools/list: an agent turned off in the settings disappears at the next start.
  const enabledAdapters = () => adapters.filter((a) => effective(a.id).values.enabled);
  const currentTools = () => toolList(enabledAdapters());
  housekeeping();
  depth(); // walk the process tree once, before the first call
  pageForTasks();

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
    if (params.name === "list_jobs" && a.open_page === true) return openOnRequest();
    if (params.name === "list_jobs") return formatJobList(listJobs({ limit: Math.min(Math.max(Number(a.limit) || 20, 1), 200) }));
    const r = launch(adapters, params.name, a, { onProgress });
    if (r.text !== undefined) return r.text;
    openByItself();
    if (r.background) return `Started ${r.what} job ${r.job.id} in the background${r.detail}. Read it with get_job job_id="${r.job.id}" (wait_s to wait, cancel=true to stop), or the user can follow it on the watch page (list_jobs open_page=true opens it).`;
    inflight.set(id, r.job);
    try { return r.prefix + await r.job.done; } finally { inflight.delete(id); }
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
          if (!(e instanceof UserError)) log("error", { event: "call-error", tool: params.name, message: String(e.message).split(/[:\n]/)[0].slice(0, 100) }); // what follows can quote the prompt or the answer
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
