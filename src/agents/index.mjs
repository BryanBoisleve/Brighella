// Every agent Brighella can call, by id and by tool name.
import codex from "./codex.mjs";
import claude from "./claude.mjs";
import gemini from "./gemini.mjs";
import mistral from "./mistral.mjs";
import grok from "./grok.mjs";
import copilot from "./copilot.mjs";

export const AGENT_LIST = [codex, claude, gemini, mistral, grok, copilot];
export const BY_ID = Object.fromEntries(AGENT_LIST.map((a) => [a.id, a]));
export const BY_TOOL = Object.fromEntries(AGENT_LIST.map((a) => [a.tool, a]));
// The agents that can also be the master (Brighella is registered in their CLI).
export const MASTERS = ["claude", "codex", "gemini"];
