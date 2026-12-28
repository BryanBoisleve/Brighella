// Roles: a short brief put before the prompt, so that "role": "security" gets a security review
// without writing it each time. The user's own roles are text files, <config>/roles/<name>.md,
// and win over the built-in ones. A role never changes what an agent may read or write.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./paths.mjs";

export const BUILT_IN = {
  reviewer: "Act as a careful code reviewer. Look for real bugs, regressions and missed cases. For each: file:line, what goes wrong and with which input, and a concrete fix. Rank by severity. Skip style remarks. If you find nothing serious, say so.",
  security: "Act as a security reviewer. Look for ways an attacker could abuse this code: injection, path traversal, missing checks, leaked secrets, unsafe defaults. For each: file:line, how it would be exploited, how bad it is, and the fix. Do not report what cannot be reached.",
  tester: "Act as a test engineer. Find what is not tested and most likely to break: edge cases, error paths, wrong input. Use the project's own test tools and style. Prefer few tests that would catch a real bug over many that repeat the code.",
  skeptic: "Act as a skeptic. Assume the plan or claim is wrong and try to show it: hidden assumptions, cases it does not cover, simpler options. Say what evidence would change your mind. End with what does hold up.",
  architect: "Act as a software architect. Judge the structure: responsibilities, dependencies, what will be hard to change. Offer two or three options with their trade-offs, then recommend one that fits this project's size.",
  simplifier: "Act as a simplifier. Find what can be removed or made plainer without changing behaviour: dead code, needless layers, repeated logic. For each, show the simpler form and why it is safe.",
  debugger: "Act as a debugger. Find the root cause before any fix: list the possible causes, check them against the code, and say which evidence confirms the one you keep. Then give the smallest fix.",
  teacher: "Act as a patient teacher. Explain in plain words for someone who does not know this code: what it does, why it is made this way, then the details that matter. Use a small example.",
};

const rolesDir = () => join(configDir(), "roles");
const NAME = /^[\w-]{1,40}$/;

export function listRoles() {
  let own = [];
  try { own = readdirSync(rolesDir()).filter((f) => f.endsWith(".md") && NAME.test(f.slice(0, -3))).map((f) => f.slice(0, -3)); } catch { /* none */ }
  return { dir: rolesDir(), own: own.sort(), builtIn: Object.keys(BUILT_IN) };
}

// The brief of a role, or null when there is no such role.
export function roleText(name) {
  if (typeof name !== "string" || !NAME.test(name)) return null;
  try { const t = readFileSync(join(rolesDir(), `${name}.md`), "utf8").trim(); if (t) return t; } catch { /* not a role of the user */ }
  return Object.hasOwn(BUILT_IN, name) ? BUILT_IN[name] : null;
}
