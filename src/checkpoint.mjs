// Snapshot before a write call, then report what the agent changed.
// In a git repo: a commit object built from a temporary index (the user's index and working
// tree are never touched), kept under refs/brighella/<job>. Elsewhere: a scan of mtimes and sizes.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const GIT_ID = {
  GIT_AUTHOR_NAME: "brighella", GIT_AUTHOR_EMAIL: "brighella@localhost",
  GIT_COMMITTER_NAME: "brighella", GIT_COMMITTER_EMAIL: "brighella@localhost",
};
const IGNORED = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".tox", ".mypy_cache"]);
const MAX_FILES = 50_000;

export const GIT_IDENTITY = GIT_ID;
// raw=true: stdout as is (diffs: trailing spaces on the last line matter).
export function git(cwd, args, env, { raw = false } = {}) {
  const r = spawnSync("git", args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || String(r.error)).trim()}`);
  return raw ? r.stdout : r.stdout.trim();
}

export function gitTree(root) {
  const dir = mkdtempSync(join(tmpdir(), "brighella-idx-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    let head = null;
    try { head = git(root, ["rev-parse", "--verify", "-q", "HEAD"]); } catch { /* no commit yet */ }
    if (head) git(root, ["read-tree", head], env);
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
      return { kind: "git", root, cwd, sha, tree, prefix };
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
    const status = git(snap.root, ["diff", "--name-status", "--no-renames", snap.tree, tree, "--", rel]);
    const stat = git(snap.root, ["diff", "--stat", snap.tree, tree, "--", rel]);
    const out = { added: [], modified: [], deleted: [], stat };
    for (const line of status.split("\n").filter(Boolean)) {
      const [code, ...rest] = line.split("\t");
      const full = rest.join("\t"); // relative to the repo root, with "/"
      const p = prefix && full.startsWith(`${prefix}/`) ? full.slice(prefix.length + 1) : full;
      (code[0] === "A" ? out.added : code[0] === "D" ? out.deleted : out.modified).push(p);
    }
    const q = (s) => (process.platform === "win32" ? `"${s}"` : JSON.stringify(s));
    out.undo = `git -C ${q(snap.root)} restore --source=${snap.sha} --worktree -- ${q(rel)}` +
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
  if (!n) return "Files changed: none.";
  const list = (label, a) => (a.length ? `${label} (${a.length}): ${a.slice(0, 50).join(", ")}${a.length > 50 ? ", ..." : ""}\n` : "");
  return `Files changed: ${n}\n` + list("added", c.added) + list("modified", c.modified) + list("deleted", c.deleted) +
    (c.undo ? `Undo: ${c.undo}` : "No git repo: no automatic undo.");
}

// Unified diff between the snapshot and the folder now (new files included), for a review.
// Raw output: trailing spaces on the last line matter.
export function diffText(snap, maxChars = 200_000) {
  if (!snap || snap.kind !== "git") return null;
  try {
    const { tree } = gitTree(snap.root);
    const rel = (snap.prefix || "").replace(/\/$/, "") || ".";
    const d = git(snap.root, ["diff", "--no-color", "--no-renames", snap.tree, tree, "--", rel], {}, { raw: true });
    return d.length > maxChars ? `${d.slice(0, maxChars)}\n[diff truncated at ${maxChars} characters]` : d;
  } catch { return null; }
}
