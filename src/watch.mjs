// `brighella watch`: a local page that shows every job (all conversations), their last step,
// group tasks, answers and usage stats, with a stop button. Served on 127.0.0.1 only, behind a
// random token, with a Host check against DNS rebinding.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { listJobs, requestCancel, outFileOf } from "./run.mjs";
import { computeStats } from "./stats.mjs";
import { VERSION } from "./paths.mjs";

function openBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).unref(); } catch { /* print only */ }
}

export function startWatch({ port = 0, open = true, host = "127.0.0.1" } = {}) {
  const token = randomBytes(16).toString("hex");
  const tokenBuf = Buffer.from(token);
  const okToken = (t) => {
    if (typeof t !== "string") return false;
    const b = Buffer.from(t);
    return b.length === tokenBuf.length && timingSafeEqual(b, tokenBuf);
  };
  let addr = null;

  const srv = createServer((req, res) => {
    let u;
    try { u = new URL(req.url, "http://x"); } catch { res.writeHead(400); return res.end(); }
    const send = (code, type, body) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      res.end(body);
    };
    const hostOk = [`127.0.0.1:${addr?.port}`, `localhost:${addr?.port}`].includes(req.headers.host);
    if (!hostOk) return send(403, "text/plain", "forbidden host");
    if (!okToken(u.searchParams.get("t"))) return send(403, "text/plain", "missing or wrong token: open the URL printed by `brighella watch`");
    try {
      if (req.method === "GET" && u.pathname === "/") return send(200, "text/html; charset=utf-8", PAGE.replace("__TOKEN__", token).replace("__VERSION__", VERSION));
      if (req.method === "GET" && u.pathname === "/api/state") {
        return send(200, "application/json", JSON.stringify({ now: Date.now(), jobs: listJobs({ limit: 80, all: true }), stats: computeStats(Number(u.searchParams.get("days")) || 7) }));
      }
      if (req.method === "GET" && u.pathname === "/api/answer") {
        const id = u.searchParams.get("id") || "";
        if (!/^[0-9a-f]{8}$/.test(id)) return send(400, "text/plain", "bad id");
        let text = "";
        try { text = readFileSync(outFileOf(id), "utf8"); } catch { return send(404, "text/plain", "no answer on disk"); }
        return send(200, "text/plain; charset=utf-8", text.slice(0, 200_000));
      }
      if (req.method === "POST" && u.pathname === "/api/cancel") {
        const r = requestCancel(u.searchParams.get("id") || "");
        return send(200, "application/json", JSON.stringify({ ok: true, result: r }));
      }
      return send(404, "text/plain", "not found");
    } catch (e) { return send(400, "application/json", JSON.stringify({ ok: false, error: e.message })); }
  });

  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(port, host, () => {
      addr = srv.address();
      const url = `http://127.0.0.1:${addr.port}/?t=${token}`;
      if (open) openBrowser(url);
      resolve({ url, port: addr.port, token, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brighella watch</title>
<style>
:root { color-scheme: light dark; --bg:#fbfaf8; --fg:#1d1b18; --mute:#6f6a62; --card:#fff; --line:#e6e1d9; --acc:#b4532a; --ok:#2f7d4f; --bad:#b3261e; --run:#1f5fa8; }
@media (prefers-color-scheme: dark) { :root { --bg:#161513; --fg:#ece8e1; --mute:#9d978d; --card:#1f1e1b; --line:#35322d; --acc:#e08a5f; --ok:#5fbf86; --bad:#f08279; --run:#7fb0ee; } }
* { box-sizing: border-box; }
body { margin:0; font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--fg); }
header { display:flex; align-items:baseline; gap:12px; padding:18px 24px 8px; }
header h1 { margin:0; font-size:20px; } header span { color:var(--mute); }
main { padding: 0 24px 40px; display:grid; gap:20px; }
h2 { font-size:13px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:12px 0 8px; }
.cards { display:grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap:12px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
.card .top { display:flex; justify-content:space-between; gap:8px; align-items:center; }
.tag { font-size:12px; padding:1px 8px; border-radius:99px; border:1px solid var(--line); color:var(--mute); }
.st-running { color:var(--run); } .st-done { color:var(--ok); } .st-failed, .st-lost { color:var(--bad); } .st-cancelled, .st-timeout { color:var(--acc); }
.title { margin:6px 0 4px; font-weight:600; word-break:break-word; }
.step { color:var(--mute); font-size:13px; word-break:break-word; }
.kids { margin-top:8px; display:grid; gap:4px; font-size:13px; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
button { font:inherit; border:1px solid var(--line); background:transparent; color:var(--fg); border-radius:7px; padding:3px 10px; cursor:pointer; }
button:hover { border-color:var(--acc); color:var(--acc); }
table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
th, td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); font-size:13px; vertical-align:top; }
th { color:var(--mute); font-weight:500; } td.n, th.n { text-align:right; font-variant-numeric: tabular-nums; }
tr.click { cursor:pointer; } tr.click:hover td { background: color-mix(in srgb, var(--acc) 7%, transparent); }
pre { white-space:pre-wrap; word-break:break-word; background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; max-height:60vh; overflow:auto; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.empty { color:var(--mute); padding:10px 0; }
</style></head><body>
<header><h1>Brighella</h1><span>watch, v__VERSION__</span><span id="clock"></span></header>
<main>
  <section><h2>Running</h2><div id="running" class="cards"></div></section>
  <section><h2>Recent</h2><table><thead><tr><th>Job</th><th>Status</th><th>Agent</th><th>Model, effort</th><th>Mode</th><th>Task</th><th class="n">Duration</th><th class="n">Started</th></tr></thead><tbody id="recent"></tbody></table></section>
  <section id="answerBox" hidden><h2 id="answerTitle">Answer</h2><pre id="answer"></pre></section>
  <section><h2>Usage, last 7 days</h2><div id="stats"></div></section>
</main>
<script>
const T = "__TOKEN__";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const dur = (ms) => { const s = Math.round(ms / 1000); return s < 90 ? s + " s" : s < 5400 ? Math.round(s / 60) + " min" : (s / 3600).toFixed(1) + " h"; };
async function api(path, opts) { const r = await fetch(path + (path.includes("?") ? "&" : "?") + "t=" + T, opts); if (!r.ok) throw new Error(await r.text()); return r; }
async function stop(id) { try { await api("/api/cancel?id=" + id, { method: "POST" }); } catch (e) { alert(e.message); } refresh(); }
async function show(id) {
  try { const r = await api("/api/answer?id=" + id); $("answer").textContent = await r.text(); }
  catch (e) { $("answer").textContent = "(" + e.message + ")"; }
  $("answerTitle").textContent = "Answer of job " + id; $("answerBox").hidden = false; $("answerBox").scrollIntoView({ behavior: "smooth" });
}
const used = (j) => j.level ? esc(j.model || "CLI default") + ' <span class="tag" title="reasoning effort">' + esc(j.effort || "default") + '</span>' : "";
function render(s) {
  const byId = Object.fromEntries(s.jobs.map((j) => [j.id, j]));
  const top = s.jobs.filter((j) => !j.group || !byId[j.group]);
  const running = top.filter((j) => j.status === "running");
  $("running").innerHTML = running.length ? running.map((j) => {
    const kids = (j.children || []).map((c) => byId[c]).filter(Boolean);
    return '<div class="card"><div class="top"><span><b>' + esc(j.agent) + '</b> <span class="tag">' + esc(j.mode || j.kind) + '</span></span>' +
      '<span class="st-running">' + dur(s.now - j.started) + '</span></div>' +
      (used(j) ? '<div class="step">' + used(j) + ' <span class="tag" title="level">' + esc(j.level) + '</span></div>' : "") + '<div class="title">' + esc(j.title) + '</div><div class="step">' + esc(j.progress || "starting") + '</div>' +
      (j.cwd ? '<div class="step">' + esc(j.cwd) + '</div>' : "") +
      (kids.length ? '<div class="kids">' + kids.map((k) => '<div><span class="st-' + esc(k.status) + '">' + esc(k.status) + '</span> ' + esc(k.agent) + ' ' + used(k) + ': ' + esc(k.progress || k.title) + '</div>').join("") + '</div>' : "") +
      '<div style="margin-top:10px"><button onclick="stop(\\'' + j.id + '\\')">Stop</button></div></div>';
  }).join("") : '<div class="empty">Nothing running.</div>';
  const recent = top.filter((j) => j.status !== "running").slice(0, 40);
  $("recent").innerHTML = recent.length ? recent.map((j) =>
    '<tr class="click" onclick="show(\\'' + j.id + '\\')"><td>' + esc(j.id) + '</td><td class="st-' + esc(j.status) + '">' + esc(j.status) + '</td><td>' + esc(j.agent) + '</td><td>' + (used(j) || (j.children || []).map((c) => byId[c]).filter((k) => k && k.level).map((k) => '<div>' + esc(k.agent) + ': ' + used(k) + '</div>').join("") || "-") + '</td><td>' + esc(j.mode || j.kind) +
    '</td><td>' + esc(j.title) + (j.error ? '<div class="step">' + esc(String(j.error).slice(0, 200)) + '</div>' : "") + '</td><td class="n">' + (j.ended ? dur(j.ended - j.started) : "-") +
    '</td><td class="n">' + dur(s.now - j.started) + ' ago</td></tr>').join("") : '<tr><td colspan="8" class="empty">No jobs yet.</td></tr>';
  const a = s.stats.agents;
  $("stats").innerHTML = a.length ? '<table><thead><tr><th>Agent</th><th>Models, effort</th><th class="n">Calls</th><th class="n">OK</th><th class="n">Failed</th><th class="n">Timeouts</th><th class="n">Quota</th><th class="n">Median</th><th class="n">p90</th><th class="n">Tokens in</th><th class="n">Tokens out</th></tr></thead><tbody>' +
    a.map((x) => '<tr><td>' + esc(x.label) + '</td><td>' + (Object.entries(x.models).sort((p, q) => q[1] - p[1]).slice(0, 4).map(([k, c]) => '<div>' + esc(k) + ' <span class="step">x' + c + '</span></div>').join("") || "-") + '</td><td class="n">' + x.calls + '</td><td class="n">' + Math.round(100 * x.successRate) + '%</td><td class="n">' + x.failed + '</td><td class="n">' + x.timeout +
      '</td><td class="n">' + x.quota + '</td><td class="n">' + (x.medianMs == null ? "-" : dur(x.medianMs)) + '</td><td class="n">' + (x.p90Ms == null ? "-" : dur(x.p90Ms)) +
      '</td><td class="n">' + x.tokensIn.toLocaleString() + '</td><td class="n">' + x.tokensOut.toLocaleString() + '</td></tr>').join("") + '</tbody></table>' : '<div class="empty">No calls in the last 7 days.</div>';
  $("clock").textContent = new Date(s.now).toLocaleTimeString();
}
async function refresh() { try { render(await (await api("/api/state")).json()); } catch (e) { $("clock").textContent = "disconnected: " + e.message; } }
refresh(); setInterval(refresh, 1500);
</script></body></html>`;
