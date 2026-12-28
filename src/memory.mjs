// Project memory: a short text per project, written or approved by the user, put before what the
// agents are asked about that project. It is kept in <config>/memory, never in the repository: a
// cloned project cannot slip instructions to the agents through it.
//
// With memory_suggest=true an agent may suggest a line at the end of its answer. It waits in
// <state>/memory, and no agent sees it before the user accepts it.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { configDir, privateState, stateDir } from "./paths.mjs";
import { git } from "./checkpoint.mjs";
import { withMutexSync } from "./mutex.mjs";
import { looksSecret } from "./text.mjs";
import { UserError } from "./errors.mjs";

export const MAX_BYTES = 4000;
const MAX_WAITING = 20, MAX_LINE = 300;
export const memoryDir = () => join(configDir(), "memory");
const waitingDir = () => join(stateDir(), "memory");

// The main folder of the repository, the same for all its worktrees; the folder itself outside git.
export function projectOf(cwd) {
  let dir = realpathSync.native(cwd);
  try {
    const common = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    dir = realpathSync.native(basename(common) === ".git" ? dirname(common) : git(dir, ["rev-parse", "--show-toplevel"]));
  } catch { /* not a repository */ }
  const id = process.platform === "win32" ? dir.toLowerCase() : dir;
  return { dir, key: `${basename(dir).replace(/[^\w-]+/g, "-").slice(0, 40) || "project"}-${createHash("sha256").update(id).digest("hex").slice(0, 10)}` };
}
const fileOf = (p) => join(memoryDir(), `${p.key}.md`);
const waitingFile = (p) => join(waitingDir(), `${p.key}.json`);

const read = (f) => { try { return readFileSync(f, "utf8").replace(/^\uFEFF/, "").trim(); } catch { return ""; } };
function write(f, text) {
  mkdirSync(dirname(f), { recursive: true });
  const t = `${f}.${process.pid}.tmp`;
  writeFileSync(t, text, { mode: 0o600 });
  renameSync(t, f);
}

// { dir, file, text } of a project.
export function getMemory(cwd) { const p = projectOf(cwd); return { dir: p.dir, file: fileOf(p), text: read(fileOf(p)) }; }

export function setMemory(cwd, text) {
  const p = projectOf(cwd), t = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (Buffer.byteLength(t) > MAX_BYTES) throw new UserError(`The memory of a project holds at most ${MAX_BYTES} bytes, this makes ${Buffer.byteLength(t)}. It goes with every call: keep what matters.`);
  if (looksSecret(t)) throw new UserError("This seems to contain a key or a token. The memory goes to every agent: leave it out.");
  if (t) write(fileOf(p), `${t}\n`); else rmSync(fileOf(p), { force: true });
  return t;
}
export const addMemory = (cwd, line) => {
  const l = String(line || "").replace(/\s+/g, " ").trim();
  if (!l) throw new UserError("what should be remembered?");
  return setMemory(cwd, [getMemory(cwd).text, `- ${l.replace(/^- /, "")}`].filter(Boolean).join("\n"));
};
export function forgetMemory(cwd, n) {
  const lines = getMemory(cwd).text.split("\n");
  if (!Number.isInteger(n) || n < 1 || n > lines.length || !lines[0]) throw new UserError(`there is no line ${n}`);
  lines.splice(n - 1, 1);
  return setMemory(cwd, lines.join("\n"));
}

// What goes before a prompt, or "". Projects without a memory cost nothing: no git call either.
export function memoryFor(cwd) {
  if (!existsSync(memoryDir())) return "";
  const { text, file } = getMemory(cwd);
  if (!text) return "";
  if (Buffer.byteLength(text) > MAX_BYTES || looksSecret(text)) throw new UserError(`The memory of this project cannot be sent: ${looksSecret(text) ? "it seems to contain a key or a token" : `it is over ${MAX_BYTES} bytes`}. Fix ${file}.`);
  return `What the user wants every agent to know about this project:\n<project_memory>\n${text}\n</project_memory>\n\n`;
}

// ---------- suggestions ----------

export const SUGGEST = "\n\nIf this work taught you a lasting fact about this project that would have saved you time (a convention, a trap, a command), and only then, end your answer with one line: MEMORY: <the fact, in one sentence>. The user decides whether to keep it.";
const LINE = /^[ \t*_`>-]*MEMORY:[ \t*_`]*(.+)$/gm;

// Takes the suggestion out of an answer: { answer, line }.
export function takeSuggestion(answer) {
  const m = [...answer.matchAll(LINE)].at(-1);
  if (!m || answer.slice(m.index + m[0].length).trim()) return { answer, line: null }; // only the very last line
  return { answer: answer.slice(0, m.index).trim(), line: m[1].replace(/[*_`]+$/, "").replace(/\s+/g, " ").trim().slice(0, MAX_LINE) };
}

export const waitingFor = (cwd) => { try { const l = JSON.parse(readFileSync(waitingFile(projectOf(cwd)), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; } };
function changeWaiting(cwd, f) {
  const p = projectOf(cwd);
  privateState();
  mkdirSync(waitingDir(), { recursive: true });
  return withMutexSync(`${waitingFile(p)}.mutex`, () => { const l = waitingFor(cwd), r = f(l); write(waitingFile(p), JSON.stringify(l)); return r; });
}
// true when it now waits for the user.
export function suggest(cwd, { line, agent, job }) {
  if (!line || looksSecret(line) || getMemory(cwd).text.includes(line)) return false;
  return changeWaiting(cwd, (l) => {
    if (l.length >= MAX_WAITING || l.some((x) => x.text === line)) return false;
    l.push({ id: randomUUID().slice(0, 8), text: line, agent, job, t: Date.now() });
    return true;
  });
}
export function decide(cwd, id, accept) {
  const one = waitingFor(cwd).find((x) => x.id === id);
  if (!one) throw new UserError(`No suggestion ${id} is waiting.`);
  if (accept) addMemory(cwd, one.text); // first: a memory that is full keeps the suggestion waiting
  changeWaiting(cwd, (l) => { l.splice(l.findIndex((x) => x.id === id), 1); });
  return one.text;
}

// ---------- the command ----------

export async function memory(args) {
  const cwd = process.cwd(), [sub = "show", ...rest] = args;
  const show = () => {
    const { dir, file, text } = getMemory(cwd), w = waitingFor(cwd);
    console.log(`Memory of ${dir}\n${text ? text.split("\n").map((l, i) => `${String(i + 1).padStart(3)}  ${l}`).join("\n") : "  empty: nothing is added to the calls."}\n\n${Buffer.byteLength(text)} of ${MAX_BYTES} bytes, in ${file}`);
    if (w.length) console.log(`\nSuggested by agents, not used until you accept:\n${w.map((x) => `  ${x.id}  ${x.text}  (${x.agent}, job ${x.job})`).join("\n")}\nbrighella memory accept <id> | reject <id>`);
  };
  switch (sub) {
    case "show": return show();
    case "add": addMemory(cwd, rest.join(" ")); return show();
    case "forget": if (rest[0] === "--all") setMemory(cwd, ""); else forgetMemory(cwd, Number(rest[0])); return show();
    case "accept": case "reject": console.log(`${sub === "accept" ? "Accepted" : "Rejected"}: ${decide(cwd, rest[0], sub === "accept")}`); return show();
    case "edit": {
      const { spawnSync } = await import("node:child_process");
      const { file, text } = getMemory(cwd);
      if (!existsSync(file)) write(file, "");
      const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
      const r = spawnSync(`${editor} "${file}"`, { stdio: "inherit", shell: true });
      if (r.status !== 0) throw new UserError(`${editor} ended with an error. Edit ${file} yourself.`);
      try { setMemory(cwd, read(file)); } catch (e) { const mine = `${file}.refused`; renameSync(file, mine); if (text) write(file, `${text}\n`); throw new UserError(`${e.message} The earlier memory is back; your text is in ${mine}.`); }
      return show();
    }
    default: throw new UserError('use: brighella memory [show | add "..." | edit | forget <line>|--all | accept <id> | reject <id>]');
  }
}
