// Snapshot before a write call, then report what the agent changed.
// In a git repo: a commit object built from a temporary index (the user's index and working
// tree are never touched), kept under refs/brighella/<job>. Elsewhere: a scan of mtimes and sizes.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, lstatSync, statSync, copyFileSync, utimesSync } from "node:fs";
import { tmpdir, devNull } from "node:os";
import { join, relative, resolve } from "node:path";
import { shellQuote, pageFile } from "./paths.mjs";
import { gitExcludes } from "./deny.mjs";

const GIT_ID = {
  GIT_AUTHOR_NAME: "brighella", GIT_AUTHOR_EMAIL: "brighella@localhost",
  GIT_COMMITTER_NAME: "brighella", GIT_COMMITTER_EMAIL: "brighella@localhost",
};
const IGNORED = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".tox", ".mypy_cache"]);
const MAX_FILES = 50_000;

export const GIT_IDENTITY = GIT_ID;
// These git commands run outside the agent's sandbox, so nothing stored in the repository may run
// through them: no hooks, no fsmonitor, no signing, and no filter defined in the repository's own
// .git/config, which an agent could have written. Filters of the user's global config
// (git-lfs) still work.
const SAFE = ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", "-c", "commit.gpgSign=false", "-c", "core.quotePath=false",
  "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false"]; // a patch always says a/ and b/: git apply counts on it
const NO_FILES = new Set(["rev-parse", "update-ref", "for-each-ref", "branch", "commit-tree"]); // any other may run a filter, even write-tree
function repoFilters(cwd, args) {
  if (NO_FILES.has(args[0])) return [];
  const r = spawnSync("git", ["config", "--list", "--show-scope", "--name-only", "-z", "--includes"], { cwd, encoding: "utf8" });
  const out = [];
  const parts = (r.stdout || "").split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = ["local", "worktree"].includes(parts[i]) && parts[i + 1].match(/^filter\.(.+)\.(clean|smudge|process|required)$/);
    if (m) out.push("-c", `filter.${m[1]}.${m[2]}=${m[2] === "required" ? "false" : ""}`);
  }
  return out;
}
// raw=true: stdout as is (diffs: trailing spaces on the last line matter).
export function git(cwd, args, env, { raw = false } = {}) {
  const r = spawnSync("git", [...SAFE, ...repoFilters(cwd, args), ...args], { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || String(r.error)).trim()}`);
  return raw ? r.stdout : r.stdout.replace(/(\r?\n)+$/, ""); // not trim(): a folder name may end with a space
}

export function gitTree(root) {
  const dir = mkdtempSync(join(tmpdir(), "brighella-idx-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    let head = null;
    try { head = git(root, ["rev-parse", "--verify", "-q", "HEAD"]); } catch { /* no commit yet */ }
    // From a copy of the user's index, git only reads the files that changed since. Its date is kept:
    // git compares it with the files' to know which ones it must read again.
    try {
      const own = resolve(root, git(root, ["rev-parse", "--git-path", "index"])), { atime, mtime } = statSync(own);
      copyFileSync(own, env.GIT_INDEX_FILE);
      utimesSync(env.GIT_INDEX_FILE, atime, mtime);
    } catch { if (head) git(root, ["read-tree", head], env); }
    git(root, ["add", "-A"], env);
    return { tree: git(root, ["write-tree"], env), head };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function scan(cwd) {
  const files = new Map();
  const walk = (d) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.size > MAX_FILES) return;
      if (IGNORED.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { const s = lstatSync(p); files.set(relative(cwd, p), `${s.mtimeMs}:${s.size}`); } catch { /* vanished */ } }
    }
  };
  walk(cwd);
  return files;
}

// Files git ignores are not in the snapshot. Their size and date tell whether the agent touched
// them (no undo). null: too many to look at.
function ignoredFiles(cwd) {
  let list;
  try { list = git(cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], {}, { raw: true }).split("\0").filter(Boolean); } catch { return null; }
  list = list.filter((f) => !f.split("/").some((d) => IGNORED.has(d)));
  if (list.length > MAX_FILES) return null;
  const out = new Map();
  for (const f of list) { try { const s = lstatSync(join(cwd, f)); out.set(f, `${s.mtimeMs}:${s.size}`); } catch { /* vanished */ } }
  return out;
}

const undoCommand = (snap, ...files) => `git -C ${shellQuote(snap.root)} --literal-pathspecs restore --source=${snap.sha} --worktree -- ${files.map((f) => shellQuote(f)).join(" ")}`;
// The undo command alone, when the changes cannot be listed.
export const undoOf = (snap) => (snap?.kind === "git" ? undoCommand(snap, (snap.prefix || "").replace(/\/$/, "") || ".") : null);

export function snapshot(cwd, job, retentionDays = 30) {
  let root = null;
  try { root = git(cwd, ["rev-parse", "--show-toplevel"]); } catch { /* not a repo or no git */ }
  if (root) {
    try {
      const { tree, head } = gitTree(root);
      const sha = git(root, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `brighella checkpoint ${job}`], GIT_ID);
      git(root, ["update-ref", `refs/brighella/${job}`, sha]);
      pruneRefs(root, retentionDays);
      // Path of cwd inside the repo, from git itself: on Windows the same folder can be spelled
      // with a short (RUNNER~1) or long name, so path.relative() is not reliable.
      let prefix = "";
      try { prefix = git(cwd, ["rev-parse", "--show-prefix"]); } catch { /* repo root */ }
      return { kind: "git", root, cwd, sha, tree, prefix, ignored: ignoredFiles(cwd) };
    } catch (e) { return { kind: "none", reason: e.message }; }
  }
  const files = scan(cwd);
  if (files.size > MAX_FILES) return { kind: "none", reason: `more than ${MAX_FILES} files, not scanned` };
  return { kind: "fs", cwd, files };
}

function pruneRefs(root, retentionDays) {
  try {
    const min = Date.now() / 1000 - retentionDays * 86_400;
    const out = git(root, ["for-each-ref", "refs/brighella", "--format=%(refname) %(committerdate:unix)"]);
    for (const line of out.split("\n").filter(Boolean)) {
      const [ref, ts] = line.split(" ");
      if (Number(ts) < min) git(root, ["update-ref", "-d", ref]);
    }
  } catch { /* best effort */ }
}

// { added, modified, deleted, stat, undo } relative to cwd, or null if unknown.
export function changes(snap) {
  if (!snap || snap.kind === "none") return null;
  if (snap.kind === "git") {
    const { tree } = gitTree(snap.root);
    const prefix = (snap.prefix || "").replace(/\/$/, "");
    const rel = prefix || ".";
    const status = git(snap.root, ["diff", "--name-status", "--no-ext-diff", "--no-textconv", "--no-renames", snap.tree, tree, "--", rel]);
    const stat = git(snap.root, ["diff", "--stat", "--no-ext-diff", "--no-textconv", snap.tree, tree, "--", rel]);
    const out = { added: [], modified: [], deleted: [], stat };
    for (const line of status.split("\n").filter(Boolean)) {
      const [code, ...rest] = line.split("\t");
      const full = rest.join("\t"); // relative to the repo root, with "/"
      const p = prefix && full.startsWith(`${prefix}/`) ? full.slice(prefix.length + 1) : full;
      (code[0] === "A" ? out.added : code[0] === "D" ? out.deleted : out.modified).push(p);
    }
    const before = snap.ignored, after = before && ignoredFiles(snap.cwd);
    out.ignored = !before || !after ? null
      : [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
    // Only what this call changed: work done since in other files is not touched.
    const back = [...out.modified, ...out.deleted].map((p) => (prefix ? `${prefix}/${p}` : p));
    out.undo = !back.length ? (out.added.length ? "delete the added files" : null)
      : (back.length > 100 ? `${undoCommand(snap, rel)}  (this puts the whole folder back, later changes included)` : undoCommand(snap, ...back)) +
      (out.added.length ? "  (then delete the added files)" : "");
    return out;
  }
  const after = scan(snap.cwd);
  const out = { added: [], modified: [], deleted: [], stat: "", undo: null };
  for (const [p, sig] of after) {
    if (!snap.files.has(p)) out.added.push(p);
    else if (snap.files.get(p) !== sig) out.modified.push(p);
  }
  for (const p of snap.files.keys()) if (!after.has(p)) out.deleted.push(p);
  return out;
}

export function formatChanges(c) {
  if (!c) return "";
  const n = c.added.length + c.modified.length + c.deleted.length;
  const ig = c.ignored?.length ? `\nAlso changed, ignored by git, so not in the undo (${c.ignored.length}): ${c.ignored.slice(0, 20).join(", ")}${c.ignored.length > 20 ? ", ..." : ""}` : "";
  if (!n) return `Files changed: none${ig ? " in git's view" : ""}.${ig}`;
  const list = (label, a) => (a.length ? `${label} (${a.length}): ${a.slice(0, 50).join(", ")}${a.length > 50 ? ", ..." : ""}\n` : "");
  return `Files changed: ${n}\n` + list("added", c.added) + list("modified", c.modified) + list("deleted", c.deleted) +
    (c.undo ? `Undo: ${c.undo}` : "No git repo: no automatic undo.") + ig;
}

// The uncommitted changes of a repository (new files included) as { root, tree, text }, without the
// files deny_paths names. null outside git or when nothing changed.
export function workingDiff(cwd, denyPaths = [], maxChars = 200_000) {
  let root;
  try { root = git(cwd, ["rev-parse", "--show-toplevel"]); } catch { return null; }
  const { tree, head } = gitTree(root);
  const base = head || git(root, ["hash-object", "-t", "tree", devNull]);
  const d = git(root, ["diff", "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", base, tree, "--", ":/", ...gitExcludes(root, denyPaths)], {}, { raw: true });
  return d ? { root, tree, text: d.length > maxChars ? `${d.slice(0, maxChars)}\n[diff truncated at ${maxChars} characters]` : d } : null;
}

// Unified diff between the snapshot and the folder now (new files included), for a review.
// Raw output: trailing spaces on the last line matter. files: only these, relative to the folder.
export function diffText(snap, { denyPaths = [], files } = {}) {
  if (!snap || snap.kind !== "git") return null;
  denyPaths = [...denyPaths, pageFile()];
  try {
    const { tree } = gitTree(snap.root);
    const rel = (snap.prefix || "").replace(/\/$/, "") || ".";
    if (files && !files.length) return "";
    const only = files ? files.map((f) => `:(top,literal)${rel === "." ? f : `${rel}/${f}`}`) : [rel === "." ? ":/" : `:(top,literal)${rel}`];
    const out = [];
    for (let i = 0; i < only.length; i += 100) out.push(git(snap.root, ["diff", "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", snap.tree, tree, "--", ...only.slice(i, i + 100), ...gitExcludes(snap.root, denyPaths)], {}, { raw: true }));
    return out.join("");
  } catch { return null; }
}
