// `brighella usage` (alias `stats`): see stats.mjs, which also feeds the watch page.
import { computeStats, formatStats, statsJson } from "./stats.mjs";

export function usage(args = []) {
  const di = args.indexOf("--days");
  const days = di > -1 ? Number(args[di + 1]) : 30;
  if (!Number.isFinite(days) || days <= 0) throw new Error("--days expects a positive number");
  const s = computeStats(days);
  console.log(args.includes("--json") ? JSON.stringify(statsJson(s), null, 2) : formatStats(s));
}
