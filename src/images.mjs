// images=[...]: pictures given with the task. CLIs with an option for it get them that way; the
// others are told where the file is and open it with their own reading tool.
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, basename } from "node:path";
import { UserError } from "./errors.mjs";

const TYPES = /\.(png|jpe?g|gif|webp)$/i;
export const MAX = 5, MAX_BYTES = 10 * 1024 * 1024;
const under = (p, dir) => { const r = relative(dir, p); return r && !r.startsWith("..") && !isAbsolute(r) ? r : null; };

// adapter.images: "option", "read" (any path), "cwd" (only inside the folder), or nothing.
export function checkImages(list, { adapter, cwd, denied, strictRead }) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX || !list.every((x) => typeof x === "string")) throw new UserError(`images must be a list of at most ${MAX} paths`);
  if (!list.length) return [];
  if (!adapter.images) throw new UserError(`${adapter.label} cannot be given images through Brighella.`);
  return list.map((raw) => {
    if (!isAbsolute(raw) || !TYPES.test(raw)) throw new UserError(`images: "${raw}" must be the absolute path of a png, jpg, gif or webp file`);
    if (!existsSync(raw)) throw new UserError(`images: ${raw} does not exist`);
    const p = realpathSync.native(raw); // a link must not lead to a denied or different file
    if (!TYPES.test(p) || !statSync(p).isFile()) throw new UserError(`images: ${raw} is not an image file`);
    if (statSync(p).size > MAX_BYTES) throw new UserError(`images: ${raw} is larger than 10 MB`);
    const hit = denied(p);
    if (hit) throw new UserError(`images: ${raw} is in a denied path (${hit})`);
    if (adapter.images !== "option" && (adapter.images === "cwd" || strictRead) && !under(p, cwd)) throw new UserError(`images: ${adapter.label} can only open images inside cwd, and ${raw} is outside it`);
    return p;
  });
}

// Paths as seen from the folder the agent works in, which can be a copy of cwd.
export function placeImages(images, { adapter, cwd, workCwd }) {
  if (cwd === workCwd || adapter.images === "option") return images;
  return images.map((p) => {
    const rel = under(p, cwd), copy = rel && join(workCwd, rel);
    if (copy && existsSync(copy)) return copy;
    if (adapter.images === "cwd") throw new UserError(`images: ${basename(p)} is not in the copy ${adapter.label} works in (ignored by git?)`);
    return p;
  });
}

export const imageNote = (images) => (images.length ? `\n\nOpen ${images.length > 1 ? "these images" : "this image"} first, they are part of the task:\n${images.map((p) => `- ${p}`).join("\n")}` : "");
