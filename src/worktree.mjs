// Isolated copies for patch=true and worktree=true calls: the agent never writes in the user's
// folder. In a git repo: a git worktree checked out at a commit of the folder's current state
// (uncommitted and untracked files included, ignored files not). Outside git (patch only): a
// copy of the folder, made into a throwaway git repo so the diff comes from git too.
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, cpSync, existsSync, statSync, realpathSync, lstatSync, readlinkSync } from "node:fs";
import { join, basename, dirname, resolve, relative, isAbsolute } from "node:path";
import { stateDir, jobsDir, folderId, shellQuote as q, pageFile } from "./paths.mjs";
import { git, gitTree, GIT_IDENTITY } from "./checkpoint.mjs";
import { deniedFolder, deniedInside, deniedName } from "./deny.mjs";

export const worktreesDir = () => join(stateDir(), "worktrees");
const metaOf = (job) => join(worktreesDir(), `${job}.json`);
const COPY_SKIP = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".tox", ".mypy_cache", "dist", "build"]);
const MAX_COPY_FILES = 20_000;

export function gitRoot(cwd) {
  try { return git(cwd, ["rev-parse", "--show-toplevel"]); } catch { return null; }
}

// A symlink in the copy that points outside it would let the agent write into the user's
// folder (or anywhere) through the copy: such copies are refused.
function escapingLinks(root) {
  const out = [];
  let n = 0;
  const walk = (d) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++n > 200_000 || out.length >= 5) return;
      if (e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isSymbolicLink()) {
        const t = readlinkSync(p);
        const target = isAbsolute(t) ? t : resolve(dirname(p), t);
        const rel = relative(root, target);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) out.push(relative(root, p));
      } else if (e.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out;
}

function refuseEscaping(iso) {
  const bad = escapingLinks(iso.wt);
  if (!bad.length) return;
  discard(iso);
  throw new Error(`symbolic links point outside the folder (${bad.join(", ")}): an isolated copy could reach your files through them. Use write=true instead`);
}

function copyFolder(src, dest, denyPaths) {
  let n = 0;
  cpSync(src, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (p) => {
      const name = basename(p);
      if (p !== src && (COPY_SKIP.has(name) || deniedName(p, denyPaths) || deniedFolder(p, denyPaths))) return false;
      if (++n > MAX_COPY_FILES) throw new Error(`more than ${MAX_COPY_FILES} files to copy: use a git repo for patch=true here`);
      return true;
    },
  });
}

// Returns { kind, root, wt, agentCwd, base, branch, prefix }.
// keep=true: a branch brighella/<job> that stays after the call (worktree=true).
// from: a commit to start from, instead of the folder as it is (bench).
export function isolate(cwd, job, { keep = false, denyPaths = [], from = null } = {}) {
  denyPaths = [...denyPaths, pageFile()];
  mkdirSync(worktreesDir(), { recursive: true });
  const wt = join(worktreesDir(), job);
  const root = gitRoot(cwd);
  const rootId = folderId(root || cwd);
  if (root) {
    const { tree, head } = from ? { tree: `${from}^{tree}`, head: from } : gitTree(root);
    // The agent's own rules name these folders where they are, not in a copy.
    const hidden = deniedInside(root, denyPaths).filter((p) => git(root, ["--literal-pathspecs", "ls-tree", "-r", "--name-only", tree, "--", p]));
    if (hidden.length) throw new Error(`the copy would hold files of a denied path (${hidden.join(", ")}). Use write=true, where the path stays denied, or add it to .gitignore`);
    // An old commit can hold a file that is ignored today.
    if (from) {
      const held = git(root, ["ls-tree", "-r", "--name-only", "-z", from], {}, { raw: true }).split("\0").filter((p) => p && deniedName(p, denyPaths));
      if (held.length) throw new Error(`that commit holds files of a denied path (${held.slice(0, 5).join(", ")})`);
    }
    const base = from || git(root, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `brighella base ${job}`], GIT_IDENTITY);
    if (!from) git(root, ["update-ref", `refs/brighella/${job}-base`, base]); // not the name of the branch, which git would then confuse; kept as long as a checkpoint: the job can be benched, a relay resumed
    let prefix = "";
    try { prefix = git(cwd, ["rev-parse", "--show-prefix"]).replace(/\/$/, ""); } catch { /* root */ }
    const branch = keep ? `brighella/${job}` : null;
    git(root, ["worktree", "add", "-q", ...(branch ? ["-b", branch] : ["--detach"]), wt, base]);
    const iso = { kind: "git", root, rootId, wt: realpathSync.native(wt), base, branch, prefix, job, keep };
    iso.agentCwd = prefix ? join(iso.wt, prefix) : iso.wt;
    writeFileSync(metaOf(job), JSON.stringify({ ...iso, created: Date.now() }));
    if (branch) refuseEscapingBranch(iso); else refuseEscaping(iso);
    return iso;
  }
  if (from) throw new Error("starting from a commit needs a git repository");
  if (keep) throw new Error("worktree=true needs a git repository (use patch=true outside git)");
  copyFolder(cwd, wt, denyPaths);
  git(wt, ["init", "-q"]);
  git(wt, ["add", "-A"]);
  git(wt, ["commit", "-q", "--allow-empty", "--no-verify", "-m", `brighella base ${job}`], GIT_IDENTITY);
  const base = git(wt, ["rev-parse", "HEAD"]);
  const iso = { kind: "copy", root: cwd, rootId, wt: realpathSync.native(wt), agentCwd: realpathSync.native(wt), base, branch: null, prefix: "", job, keep: false };
  writeFileSync(metaOf(job), JSON.stringify({ ...iso, created: Date.now() }));
  refuseEscaping(iso);
  return iso;
}

// What the agent changed in the isolated copy: { added, modified, deleted, stat, patch, patchFile, commit }.
export function collect(iso, { message } = {}) {
  git(iso.wt, ["add", "-A"]);
  const status = git(iso.wt, ["diff", "--cached", "--name-status", "--no-ext-diff", "--no-textconv", "--no-renames", iso.base]);
  const stat = git(iso.wt, ["diff", "--cached", "--stat", "--no-ext-diff", "--no-textconv", iso.base]);
  const patch = git(iso.wt, ["diff", "--src-prefix=a/", "--dst-prefix=b/", "--cached", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", iso.base], {}, { raw: true });
  const out = { added: [], modified: [], deleted: [], stat, patch, patchFile: null, commit: null };
  for (const line of status.split("\n").filter(Boolean)) {
    const [code, ...rest] = line.split("\t");
    let p = rest.join("\t");
    if (iso.prefix && p.startsWith(`${iso.prefix}/`)) p = p.slice(iso.prefix.length + 1);
    (code[0] === "A" ? out.added : code[0] === "D" ? out.deleted : out.modified).push(p);
  }
  if (out.patch) {
    mkdirSync(jobsDir(), { recursive: true });
    out.patchFile = join(jobsDir(), `${iso.job}.patch`);
    writeFileSync(out.patchFile, out.patch, { mode: 0o600 });
    // The content of each file before and after: what "apply" and "undo" check first.
    const raw = git(iso.wt, ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", iso.base], {}, { raw: true }).split("\0");
    out.blobs = [];
    for (let i = 0; i + 1 < raw.length; i += 2) { const [oldMode, newMode, before, after] = raw[i].slice(1).split(" "); out.blobs.push({ path: raw[i + 1], oldMode, newMode, before, after }); }
  }
  // One commit for the whole change, even after several tries: cherry-pick takes the last one.
  if (iso.keep) git(iso.wt, ["reset", "-q", "--soft", iso.base]);
  if (iso.keep && out.patch) {
    git(iso.wt, ["commit", "-q", "--no-verify", "-m", message || `brighella ${iso.job}`], GIT_IDENTITY);
    out.commit = git(iso.wt, ["rev-parse", "HEAD"]);
  }
  return out;
}

// The change so far, without committing it.
export function diffOf(iso) {
  git(iso.wt, ["add", "-A"]);
  return git(iso.wt, ["diff", "--src-prefix=a/", "--dst-prefix=b/", "--cached", "--no-color", "--no-ext-diff", "--no-textconv", iso.base], {}, { raw: true });
}

function refuseEscapingBranch(iso) {
  try { refuseEscaping(iso); } catch (e) {
    try { git(iso.root, ["branch", "-D", iso.branch]); } catch { /* best effort */ }
    throw e;
  }
}

export function discard(iso) {
  try {
    if (iso.kind === "git") git(iso.root, ["worktree", "remove", "--force", iso.wt]);
  } catch { /* removed below */ }
  rmSync(iso.wt, { recursive: true, force: true });
  if (iso.kind === "git") { try { git(iso.root, ["worktree", "prune"]); } catch { /* best effort */ } }
  rmSync(metaOf(iso.job), { force: true });
}

// Text for the answer's footer.
export function formatIsolated(iso, c) {
  const n = c.added.length + c.modified.length + c.deleted.length;
  const list = (label, a) => (a.length ? `${label} (${a.length}): ${a.slice(0, 50).join(", ")}${a.length > 50 ? ", ..." : ""}\n` : "");
  const files = n ? `Files changed: ${n}\n${list("added", c.added)}${list("modified", c.modified)}${list("deleted", c.deleted)}` : "Files changed: none.\n";
  if (!iso.keep) {
    return `${files}Patch mode: your folder was not touched.` +
      (c.patchFile ? `\nPatch: ${c.patchFile}\nApply it: git -C ${q(iso.root)} apply ${q(c.patchFile)}` : "");
  }
  return `${files}Worktree: ${iso.agentCwd} (branch ${iso.branch}${c.commit ? `, commit ${c.commit.slice(0, 10)}` : ""}). Your folder was not touched.` +
    (c.patchFile ? `\nApply into your folder: git -C ${q(iso.root)} apply ${q(c.patchFile)}\nOr take the commit: git -C ${q(iso.root)} cherry-pick ${iso.branch}` : "") +
    (existsSync(join(iso.wt, ".gitmodules")) ? "\nNote: git submodules are empty in a worktree." : "") +
    `\nContinue there: same session_id with cwd=${iso.agentCwd} and write=true.` +
    `\nRemove it when done: git -C ${q(iso.root)} worktree remove ${q(iso.wt)}`;
}

function lastUse(wt) {
  let t = 0;
  for (const p of [wt, join(wt, ".git")]) { try { t = Math.max(t, statSync(p).mtimeMs); } catch { /* gone */ } }
  return t;
}

// Worktrees unused for retention_days are removed (their branches are kept).
export function pruneWorktrees(retentionDays) {
  const min = Date.now() - retentionDays * 86_400_000;
  let files;
  try { files = readdirSync(worktreesDir()).filter((f) => f.endsWith(".json")); } catch { return; }
  for (const f of files) {
    try {
      const m = JSON.parse(readFileSync(join(worktreesDir(), f), "utf8"));
      // A patch copy whose call was interrupted is of no use after a day.
      if (!m.keep) { if (m.created < Date.now() - 86_400_000) discard(m); continue; }
      if (existsSync(join(jobsDir(), `${m.job}.relay.json`))) continue; // a relay that can still go on; its state expires by itself
      if (Math.max(m.created, lastUse(m.wt)) >= min) continue;
      if (existsSync(m.wt) && git(m.wt, ["status", "--porcelain"])) continue; // uncommitted work: never deleted
      discard(m);
    } catch { /* ignore */ }
  }
  // A folder without its record (crash during a patch call): remove it once old enough.
  try {
    for (const d of readdirSync(worktreesDir())) {
      const p = join(worktreesDir(), d);
      if (d.endsWith(".json") || existsSync(`${p}.json`)) continue;
      if (statSync(p).mtimeMs < Date.now() - 86_400_000) rmSync(p, { recursive: true, force: true });
    }
  } catch { /* ignore */ }
}
