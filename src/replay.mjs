// Ask again what a job was asked, from the watch page: the same agent or another one. A call that
// edited files is replayed as a patch: replaying never writes in the user's folder.
import { readRequest } from "./events.mjs";
import { readJob } from "./apply.mjs";
import { launch } from "./dispatch.mjs";
import { effective } from "./config.mjs";
import { BY_ID, BY_TOOL } from "./agents/index.mjs";
import { UserError } from "./errors.mjs";

const safe = ({ session_id, ...a }) => ({ ...a, write: false, worktree: false, patch: !!(a.write || a.patch || a.worktree) });

export function replayCall(id, { agent, level } = {}) {
  readJob(id);
  const r = readRequest(id);
  if (!r) throw new UserError(`What job ${id} was asked is not on this machine: keep_prompts was off, or the job is older than this version.`);
  let { tool } = r, args = { ...r.args };
  delete args.preview;
  if (BY_TOOL[tool]) {
    args = safe(args);
    if (agent && BY_ID[agent] && BY_ID[agent] !== BY_TOOL[tool]) {
      tool = BY_ID[agent].tool;
      for (const k of ["model", "effort", "subagents"]) delete args[k]; // names that belong to the first agent
    }
  } else {
    if (agent) throw new UserError("Another agent can be chosen only for a call to a single agent.");
    if (tool === "ask_swarm") args.tasks = args.tasks.map(safe);
  }
  if (level) args.level = level;
  args.background = effective(null).values.allow_background; // a longer time limit
  args.wait_on_quota = false;
  return { tool, args };
}

export function replay(adapters, id, opts = {}) {
  const { tool, args } = replayCall(id, opts);
  const canPreview = tool !== "ask_team";
  if (opts.preview) return { text: canPreview ? launch(adapters, tool, { ...args, preview: true }).text : `Preview: nothing was sent.\n\nask_team, mode ${args.mode}, in ${args.cwd}\nagents: ${args.agents?.join(", ") || "every available one"}${args.level ? `, level: ${args.level}` : ""}\nprompt: ${args.prompt.length} characters` };
  return { id: launch(adapters, tool, args).job.id };
}
