// deny_paths outside the agents: folders ("~/clients/**", "/srv/keys") and names ("**/.env").
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const isFolder = (p) => p.startsWith("~/") || isAbsolute(p);
const expandHome = (p) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
const fold = (x) => (process.platform === "win32" ? x.toLowerCase() : x); // no case there

// [{ raw, paths }]: each denied folder as written, and as the disk calls it when a link leads there.
export function deniedFolders(denyPaths) {
  return (denyPaths || []).map((x) => x.trim()).filter(isFolder).map((raw) => {
    const abs = resolve(expandHome(raw.replace(/[\\/]\*\*$/, "")));
    let real = abs;
    try { if (existsSync(abs)) real = realpathSync.native(abs); } catch { /* keep abs */ }
    return { raw, paths: [...new Set([abs, real])] };
  });
}

// The rule that denies this path, or null.
export function deniedFolder(path, denyPaths) {
  const c = fold(path);
  return deniedFolders(denyPaths).find(({ paths }) => paths.some((p) => { const a = fold(p); return c === a || c.startsWith(a.endsWith(sep) ? a : a + sep); }))?.raw ?? null;
}

const names = (denyPaths) => (denyPaths || []).map((x) => x.trim()).filter((p) => p && !isFolder(p));
export const nameRegex = (p) => new RegExp(`^${p.replace(/^\*\*\//, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
export const deniedName = (file, denyPaths) => names(denyPaths).find((p) => nameRegex(p).test(basename(file))) || null;

// The denied folders that are inside `root`, relative to it, with "/".
export function deniedInside(root, denyPaths) {
  let real = root;
  try { real = realpathSync.native(root); } catch { /* keep root */ }
  const out = new Set();
  for (const { paths } of deniedFolders(denyPaths)) for (const p of paths) {
    const r = relative(real, p);
    if (r && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r)) out.add(r.split(sep).join("/"));
  }
  return [...out];
}

// git pathspecs that leave out everything deny_paths names. The other pathspecs must match first.
export const gitExcludes = (root, denyPaths) => [
  ...names(denyPaths).map((p) => `:(top,exclude,glob)${p.startsWith("**/") ? p : `**/${p}`}`),
  ...deniedInside(root, denyPaths).map((p) => `:(top,exclude,literal)${p}`),
];
