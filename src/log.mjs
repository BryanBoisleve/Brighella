// Metadata-only log with size rotation. Prompts and answers are never written here.
import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { logFile, privateState } from "./paths.mjs";

const LEVELS = { off: 0, error: 1, info: 2, debug: 3 };
const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 3;

function rotate(f) {
  try {
    if (statSync(f).size < MAX_BYTES) return;
    for (let i = KEEP - 1; i >= 1; i--) if (existsSync(`${f}.${i}`)) renameSync(`${f}.${i}`, `${f}.${i + 1}`);
    renameSync(f, `${f}.1`);
  } catch { /* no file yet */ }
}

export function log(level, entry, configuredLevel = "info") {
  if ((LEVELS[level] ?? 2) > (LEVELS[configuredLevel] ?? 2)) return;
  try {
    const f = logFile();
    if (!existsSync(dirname(f))) privateState();
    mkdirSync(dirname(f), { recursive: true });
    rotate(f);
    appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), level, ...entry }) + "\n");
  } catch { /* logging must never break a call */ }
}
