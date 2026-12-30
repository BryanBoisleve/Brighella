// Desktop notification at the end of a long job (setting: notify). It names the agent and the
// outcome, never the task: notifications can show on a locked screen.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { effective } from "./config.mjs";

const LONG_MS = Number(process.env.BRIGHELLA_NOTIFY_AFTER_MS || 60_000);

// Windows: a toast, through the PowerShell that every Windows has. A toast must come from a
// registered application: this one is PowerShell's own.
const TOAST = `$ErrorActionPreference = 'Stop'
$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$x = $m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $x.GetElementsByTagName('text')
[void]$t.Item(0).AppendChild($x.CreateTextNode($env:BRIGHELLA_NOTE_TITLE))
[void]$t.Item(1).AppendChild($x.CreateTextNode($env:BRIGHELLA_NOTE_BODY))
$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))
Start-Sleep -Milliseconds 500`;

// [program, arguments, environment], or null.
export function notifyCommand(title, body, platform = process.platform) {
  // The text is passed as arguments, or in the environment, never as part of a script.
  if (platform === "darwin") return ["osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]];
  if (platform === "linux") return ["notify-send", ["--app-name=Brighella", title, body]];
  if (platform === "win32") return [join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(TOAST, "utf16le").toString("base64")], { BRIGHELLA_NOTE_TITLE: title, BRIGHELLA_NOTE_BODY: body }];
  return null;
}

export function finished(job) {
  try {
    if (job.group || !effective(null).values.notify || (!job.task && job.ended - job.started < LONG_MS)) return;
    const s = Math.round((job.ended - job.started) / 1000);
    const cmd = notifyCommand("Brighella", job.task && job.status === "done" && job.review?.snap?.kind === "patch" ? `${job.agent}: a scheduled task proposes a change, which waits for you (job ${job.id})` : `${job.agent}: ${job.status} after ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`} (job ${job.id})`);
    if (!cmd) return;
    const c = spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true, windowsHide: true, env: { ...process.env, ...cmd[2] } });
    c.on("error", () => {});
    c.unref();
  } catch { /* a notification never breaks a job */ }
}
