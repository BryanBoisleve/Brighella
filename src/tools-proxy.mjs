// The Brighella server that Antigravity starts, when a message of the chat brings the user's tools: it
// passes everything on to the page (gateway.mjs) and offers no agent.
import { createInterface } from "node:readline";

export function proxyTools(url, token) {
  createInterface({ input: process.stdin }).on("line", async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: line });
      const text = await res.text();
      if (m.id !== undefined) process.stdout.write(`${res.ok && text ? text : JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "The page of Brighella does not take this key any more." } })}\n`);
    } catch { if (m.id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "The page of Brighella is closed." } })}\n`); }
  }).on("close", () => process.exit(0));
}
