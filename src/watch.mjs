// `brighella watch`: a local page with every job (all conversations): steps, answers, diffs, ranking
// and usage, with buttons to stop, replay, apply and undo. Served on 127.0.0.1 only, behind a
// random token, with a Host check against DNS rebinding and an Origin check for the buttons.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { listJobs, requestCancel, outFileOf } from "./run.mjs";
import { computeStats } from "./stats.mjs";
import { VERSION } from "./paths.mjs";
import { readEvents, readRequest } from "./events.mjs";
import { applyJob, readJob, readPatch, patchOf } from "./apply.mjs";
import { replay } from "./replay.mjs";
import { installedAgents } from "./dispatch.mjs";
import { fileURLToPath } from "node:url";

const PAGE = fileURLToPath(new URL("./page.html", import.meta.url));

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

  // The page asks every second and a half: what costs time is worked out less often.
  const kept = new Map();
  const cached = (key, ms, f) => {
    const now = Date.now();
    if (!(kept.get(key)?.until > now)) kept.set(key, { until: now + ms, value: f() });
    return kept.get(key).value;
  };
  const adapters = () => cached("agents", 15_000, installedAgents);
  // Cut texts say so.
  const upTo = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[${text.length - max} more characters are not shown here]` : text);

  const srv = createServer(async (req, res) => {
    let u;
    try { u = new URL(req.url, "http://x"); } catch { res.writeHead(400); return res.end(); }
    const nonce = randomBytes(16).toString("base64");
    const send = (code, type, body) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      res.end(body);
    };
    const json = (code, body) => send(code, "application/json", JSON.stringify(body));
    const hosts = [`127.0.0.1:${addr?.port}`, `localhost:${addr?.port}`];
    if (!hosts.includes(req.headers.host)) return send(403, "text/plain", "forbidden host");
    const get = req.method === "GET", post = req.method === "POST";
    // An action needs the token in a header, which another site cannot send, and our own origin.
    if (post && (!okToken(req.headers["x-brighella-token"]) || !hosts.some((h) => req.headers.origin === `http://${h}`))) return send(403, "text/plain", "forbidden");
    if (!post && !okToken(req.headers["x-brighella-token"] ?? u.searchParams.get("t"))) return send(403, "text/plain", "missing or wrong token: open the URL printed by `brighella watch`");
    const id = u.searchParams.get("id") || "";
    if (id && !/^[0-9a-f]{8}$/.test(id)) return send(400, "text/plain", "bad id");
    try {
      if (get && u.pathname === "/") return send(200, "text/html; charset=utf-8", readFileSync(PAGE, "utf8").replaceAll("__NONCE__", nonce).replace("__TOKEN__", token).replace("__VERSION__", VERSION));
      if (get && u.pathname === "/api/state") {
        const days = Math.min(Math.max(Number(u.searchParams.get("days")) || 7, 1), 365);
        return json(200, { now: Date.now(), agents: adapters().map((x) => ({ id: x.id, label: x.label })), jobs: listJobs({ limit: 200, all: true }).map(({ review, footer, ...j }) => ({ ...j, patch: !!patchOf({ review }) })), stats: cached(`stats ${days}`, 5_000, () => computeStats(days)) });
      }
      if (get && u.pathname === "/api/answer") {
        let text = "";
        try { text = readFileSync(outFileOf(id), "utf8"); } catch { return send(404, "text/plain", "no answer on disk"); }
        return send(200, "text/plain; charset=utf-8", upTo(text, 500_000));
      }
      if (get && u.pathname === "/api/job") {
        const m = readJob(id), r = readRequest(id);
        const events = [{ id, agent: null }, ...(m.children || []).map((c) => { try { return { id: c, agent: readJob(c).agent }; } catch { return { id: c, agent: "?" }; } })]
          .flatMap((x) => readEvents(x.id).map((e) => ({ ...e, who: x.agent }))).sort((a, b) => a.t - b.t).slice(-2000);
        return json(200, { events, footer: m.footer || "", error: m.error || "", request: r && { tool: r.tool, prompt: String(r.args.prompt || JSON.stringify(r.args.tasks, null, 2) || "").slice(0, 100_000) } });
      }
      if (get && u.pathname === "/api/patch") return send(200, "text/plain; charset=utf-8", upTo(readPatch(id), 1_000_000));
      if (post && u.pathname === "/api/cancel") return json(200, { ok: true, result: requestCancel(id) });
      if (post && u.pathname === "/api/apply") return json(200, { ok: true, result: await applyJob(id) });
      if (post && u.pathname === "/api/undo") return json(200, { ok: true, result: await applyJob(id, { undo: true }) });
      if (post && u.pathname === "/api/replay") {
        const agent = u.searchParams.get("agent") || undefined, level = u.searchParams.get("level") || undefined;
        return json(200, { ok: true, ...replay(adapters(), id, { agent, level, preview: u.searchParams.get("preview") === "1" }) });
      }
      return send(404, "text/plain", "not found");
    } catch (e) { return json(400, { ok: false, error: e.message }); }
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
