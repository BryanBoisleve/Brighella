// Every way to ask agents something (MCP server, `brighella run`, the watch page) goes through
// launch(): same checks, same limits, same record of what was asked.
import { AGENT_LIST } from "./agents/index.mjs";
import { effective } from "./config.mjs";
import { prepare, start, reviewPrompt, noteVerdict, agentBin, modelText, bareAnswer, PLAIN, UserError } from "./run.mjs";
import { panel, swarm } from "./group.mjs";
import { team } from "./team.mjs";
import { fillRecipe } from "./recipes.mjs";
import { saveRequest } from "./events.mjs";
import { choose } from "./pick.mjs";
import { looksSecret } from "./text.mjs";

// Agents that are installed and turned on, for the callers that are not a master CLI.
export const installedAgents = () => AGENT_LIST.filter((a) => effective(a.id).values.enabled && agentBin(a));

const byName = (adapters, name) => adapters.find((x) => x.tool === name || x.id === name);

// Returns { job, background, what } or, for preview=true, { text }.
// chat: from the chat of the watch page; task: the name of a scheduled task, run: which of its hours. Never set from the arguments an agent sends.
export function launch(adapters, tool, a, { onProgress, chat, task, run } = {}) {
  if (tool === "run_recipe") {
    const r = fillRecipe(a.name, a);
    return launch(adapters, r.tool, { ...r.args, ...(a.preview !== undefined ? { preview: a.preview } : {}) }, { onProgress });
  }
  const live = adapters.filter((x) => effective(x.id).values.enabled);
  const keep = (job, background, what, prefix = "", detail = "") => {
    if (effective(null).values.keep_prompts && tool !== "review_job" && !a.resume) saveRequest(job.id, tool, a);
    return { job, background, what, prefix, detail };
  };
  if (tool === "review_job") {
    const { author } = reviewPrompt(a.job_id, a.focus);
    const reviewer = a.reviewer ? byName(adapters, a.reviewer) : (live.find((x) => x.id !== author) || live[0]);
    if (!reviewer) throw new UserError(`review_job: unknown reviewer ${a.reviewer} (available: ${live.map((x) => x.tool).join(", ")})`);
    const { prompt, cwd, model } = reviewPrompt(a.job_id, a.focus, [...new Set([...effective(null).values.deny_paths, ...effective(reviewer.id).values.deny_paths])]);
    const job = start(prepare(reviewer, { ...PLAIN, prompt, cwd, level: a.level, timeout_s: a.timeout_s }), { onProgress });
    job.done.then((text) => noteVerdict(author, model, bareAnswer(text), a.job_id), () => {});
    return keep(job, false, "review", `Review by ${reviewer.label} of job ${a.job_id} (written by ${author}):\n\n`);
  }
  if (tool === "ask_team") {
    const t = team(adapters, a, { onProgress: a.background ? undefined : onProgress });
    return a.preview ? { text: t } : keep(t, !!a.background, a.mode);
  }
  if (tool === "ask_all" || tool === "ask_swarm") {
    const isSwarm = tool === "ask_swarm";
    if (!isSwarm && a.write) throw new UserError("ask_all is read-only: use ask_<agent> with write=true (or patch=true) to let one agent edit files.");
    const { values } = effective(null);
    const bg = !!(a.background ?? (isSwarm && values.allow_background && Array.isArray(a.tasks) && a.tasks.length > Math.min(Number(a.max_parallel) || values.max_parallel, values.max_parallel)));
    const g = (isSwarm ? swarm : panel)(adapters, { ...a, background: bg }, { onProgress: bg ? undefined : onProgress });
    if (a.preview) return { text: g };
    return keep(g, bg, isSwarm ? "swarm" : "ask_all", "", isSwarm ? ` (${a.tasks.length} tasks)` : "");
  }
  if (tool === "ask_auto") {
    // The others, best first, take over on a quota error.
    const { order, why } = choose(live, a);
    const { kind, ...rest } = a;
    const args = { ...(a.wait_on_quota ? {} : { fallback: order.slice(1).map((x) => x.id) }), ...rest };
    if (a.preview) return { text: `${why}\n\n${previewText([{ label: order[0].label, adapter: order[0], args }])}` };
    const p = Object.assign(prepare(order[0], args), { chosen: why });
    return keep(start(p, { onProgress: p.background ? undefined : onProgress }), p.background, order[0].label, "", `. ${why}`);
  }
  const adapter = byName(adapters, tool);
  if (!adapter) throw new UserError(`unknown tool ${tool}`);
  if (a.preview) return { text: previewText([{ label: adapter.label, adapter, args: a }]) };
  const p = prepare(adapter, a, { chat });
  return keep(start(p, { onProgress: p.background ? undefined : onProgress, task, run }), p.background, adapter.label);
}

// preview=true: what would be sent and with which rights. Nothing is started, no quota is used.
export function previewText(items) {
  const lines = items.map(({ label, adapter, args }) => {
    let p;
    try { p = prepare(adapter, { ...args, preview: true }); } catch (e) { return `## ${label}\nWould be refused: ${e.message}`; }
    const rights = p.patch ? "edits a throwaway copy, your folder is not touched" : p.worktree ? "edits a separate git worktree" : p.write ? "edits files in the folder" : "read-only";
    return [`## ${label}`, modelText({ model: p.model || adapter.defaultModel?.(), effort: p.effort, level: p.level }), `folder: ${p.cwd}`,
      `rights: ${rights}, web search ${p.webSearch ? "on" : "off"}`,
      `prompt: ${p.prompt.length} characters${p.images.length ? `, ${p.images.length} image(s)` : ""}${p.memory ? ", project memory included" : ""}; time limit ${Math.round(p.timeoutMs / 1000)} s`,
      ...(p.expect ? [`then checked against ${p.expect.length} criteria, at most ${p.maxTries} tries`] : []),
      ...(p.reviewBy && !p.expect ? [`changes reviewed by ${p.reviewBy}`] : []),
      ...(looksSecret(p.prompt) ? ["WARNING: the prompt seems to contain a key or token. Remove it before sending."] : []),
    ].join("\n");
  });
  return `Preview: nothing was sent.\n\n${lines.join("\n\n")}`;
}
