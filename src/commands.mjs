// Slash commands for Claude Code: ~/.claude/commands/brighella/<name>.md, typed /brighella:<name>.
// The plugin has the same ones in commands/: `node scripts/plugin-files.mjs` writes them.
// Each one only tells Claude which Brighella tool to call. setup writes them, uninstall removes them.
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { claudeHome } from "./paths.mjs";
import { join } from "node:path";

const MARK = "<!-- Written by Brighella setup. Your edits are lost at the next setup: copy this file under another name to change it. -->";
const CWD = "Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is.";

export const COMMANDS = {
  ask: ["Ask the other agents and compare their answers", "<question>",
    `Call the Brighella tool ask_all with this question. ${CWD} Then check each claim against the code, and give me one answer: what they agree on, where they disagree, and what you found true.`],
  review: ["Have the other agents review the current changes", "[what to look at first]",
    `Have the uncommitted changes of this repository reviewed by the other agents: call the Brighella tool ask_all with role="reviewer" and a prompt that asks them to review the output of git diff HEAD and the untracked files. They have no shell: include the diff in the prompt, or name the changed files if it is long. Leave out any secret. ${CWD} Then check each problem against the code yourself, and list only the real ones, most serious first. What to look at first (may be empty):`],
  debate: ["Have the agents debate a decision", "<question>",
    `Call the Brighella tool ask_team with mode="debate", background=true unless the settings refuse background jobs, then wait for it with get_job, and this question. ${CWD} Then tell me what they agree on, what they still disagree on, and which side the code supports.`],
  race: ["The first agent with a good answer wins", "<question>",
    `Call the Brighella tool ask_team with mode="race" and this question. ${CWD} Give me the winner's answer, and say who won. If the task asks for a code change, add patch=true and show me the diff before applying anything.`],
  patch: ["Have another agent make a change, as a diff to approve", "[agent] <task>",
    `Have another agent do this task as a patch: call the Brighella tool ask_<agent> with patch=true. Use the agent I name first, or else the one you judge best. ${CWD} Read the diff, tell me what you think of it, and wait for my yes before applying it.`],
  split: ["Split a job between the agents", "<tasks>",
    `Split this work into independent tasks and call the Brighella tool ask_swarm, one agent per task, with worktree=true for those that edit files. ${CWD} Show me the split in one line per task first. When they finish, sum up each result and how to take the changes. The work:`],
  jury: ["The agents mark each other's answers, best one first", "<question or change>",
    `Call the Brighella tool ask_team with mode="jury", background=true unless the settings refuse background jobs, then wait for it with get_job, and this request. ${CWD} Add patch=true if it asks for a code change. Give me the ranking with the marks, then the best answer, and say whether you agree with the ranking after checking it against the code.`],
  relay: ["Plan, code, review: one agent after another", "<task>",
    `Call the Brighella tool ask_team with mode="relay", background=true unless the settings refuse background jobs, then wait for it with get_job, and this task. ${CWD} The work is done in a separate worktree. If I want to approve the plan first, add approve_plan=true, show me the plan, and go on (resume, with what I said as note) only after my answer. When it is finished, tell me what the review says, show me the changes in short, and how to take them. Do not merge anything without my yes. The task:`],
  auto: ["The agent that does best on your own work does it", "<task>",
    `Call the Brighella tool ask_auto with this task, and the kind that fits it. ${CWD} Add patch=true if it asks for a code change, and show me the diff before applying anything. Tell me which agent was chosen and why, as the answer says. The task:`],
  recipe: ["Run a saved recipe", "[name] <what it is about>",
    `Call the Brighella tool run_recipe with the recipe I name first and the rest as input. Without a name, pick the one that fits best among those the tool lists, and say which. ${CWD} Then sum up the result and check its main claims against the code. My request:`],
  jobs: ["What the agents are doing", "", "Call the Brighella tool list_jobs, and tell me briefly what is running, what finished lately and what failed."],
  watch: ["Open the page that shows what the agents do", "", "Call the Brighella tool list_jobs with open_page=true: it opens a local page in my browser. Tell me what it answers, in one line."],
};

export const commandsDir = () => join(claudeHome(), "commands", "brighella");
export const commandText = ([description, hint, body], mark = `${MARK}\n`) => `---\ndescription: ${JSON.stringify(description)}\n${hint ? `argument-hint: ${JSON.stringify(hint)}\n` : ""}---\n${mark}${body}${hint ? "\n\n$ARGUMENTS" : ""}\n`;
const ours = (f) => { try { return readFileSync(f, "utf8").includes(MARK); } catch { return false; } };

// Files we did not write are never replaced or removed.
export function writeCommands() {
  removeCommands();
  mkdirSync(commandsDir(), { recursive: true });
  const kept = [];
  for (const [name, c] of Object.entries(COMMANDS)) {
    const f = join(commandsDir(), `${name}.md`);
    if (existsSync(f)) kept.push(name); else writeFileSync(f, commandText(c));
  }
  return kept;
}

export function removeCommands() {
  let n = 0;
  try {
    for (const f of Object.keys(COMMANDS).map((x) => join(commandsDir(), `${x}.md`))) if (ours(f)) { rmSync(f); n++; } // a copy under another name is the user's
    rmdirSync(commandsDir()); // only when empty
  } catch { /* none, or the user's own files are in it */ }
  return n;
}
