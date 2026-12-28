// Desktop notification at the end of a long job (setting: notify). It names the agent and the
// outcome, never the task: notifications can show on a locked screen.
import { spawn } from "node:child_process";
import { effective } from "./config.mjs";

const LONG_MS = Number(process.env.BRIGHELLA_NOTIFY_AFTER_MS || 60_000);

export function notifyCommand(title, body, platform = process.platform) {
  // Passed as arguments, never as script text.
  if (platform === "darwin") return ["osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]];
  if (platform === "linux") return ["notify-send", ["--app-name=Brighella", title, body]];
  return null;
}

export function finished(job) {
  try {
    if (job.group || !effective(null).values.notify || job.ended - job.started < LONG_MS) return;
    const s = Math.round((job.ended - job.started) / 1000);
    const cmd = notifyCommand("Brighella", `${job.agent}: ${job.status} after ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`} (job ${job.id})`);
    if (!cmd) return;
    const c = spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true });
    c.on("error", () => {});
    c.unref();
  } catch { /* a notification never breaks a job */ }
}
