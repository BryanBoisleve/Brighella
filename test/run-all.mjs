// Runs every test/*.test.mjs with node --test. A script instead of a shell glob, because
// npm runs scripts with cmd.exe on Windows, which does not expand `*`.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith(".test.mjs")).sort().map((f) => join(dir, f));
const r = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...files], { stdio: "inherit", env: { ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never" } });
process.exit(r.status ?? 1);
