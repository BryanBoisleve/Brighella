// Looks for words in what was said in the conversations of every CLI. It can read gigabytes, so it runs
// in a thread of its own: the page goes on answering, and stops the search by ending the thread.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { UserError } from "./errors.mjs";

const MOST_HITS = 40;

// Without accents nor capitals. Most lines have none of the former, and going through them all is slow.
const plain = (s) => (/[^\x00-\x7f]/.test(s) ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s).toLowerCase();
export function snippet(text, words, around = 90) {
  const t = text.replace(/\s+/g, " ").normalize("NFC"), i = Math.max(0, Math.min(...words.map((w) => plain(t).indexOf(w)).filter((x) => x >= 0)));
  const from = Math.max(0, i - around / 2), to = Math.min(t.length, i + around * 1.5);
  return `${from ? "..." : ""}${t.slice(from, to).trim()}${to < t.length ? "..." : ""}`;
}

export function searchChats(agents, q, { ms = 20_000, on } = {}) {
  const words = plain(String(q || "")).split(/\s+/).filter(Boolean);
  if (!words.some((w) => w.length > 1)) throw new UserError("Write a word of at least two letters.");
  return new Promise((resolve, reject) => {
    const hits = [], w = new Worker(fileURLToPath(import.meta.url), { workerData: { agents, words } });
    let read = 0, over = false;
    const end = (complete) => { if (over) return; over = true; clearTimeout(timer); w.terminate(); resolve({ hits, read, complete }); };
    const timer = setTimeout(() => end(false), ms);
    on?.(() => end(false));
    w.on("message", (m) => { if (m.hit) { hits.push(m.hit); if (hits.length >= MOST_HITS) end(false); } else if (m.done) end(true); else read = m.read; });
    w.on("error", (e) => { if (!over) { over = true; clearTimeout(timer); reject(e); } });
    w.on("exit", () => end(true));
  });
}

if (!isMainThread && workerData?.words) {
  const { everyChat, firstWith } = await import("./chats.mjs");
  const { agents, words } = workerData;
  let read = 0;
  for (const c of everyChat(agents)) {
    let m = null;
    try { m = firstWith(c, words, plain); } catch { /* being written, or a form that is not known */ }
    parentPort.postMessage({ read: ++read });
    if (m) parentPort.postMessage({ hit: { agent: c.agent, id: c.id, title: c.title, cwd: c.cwd, at: c.at, k: m.k, role: m.role, text: snippet(m.text, words) } });
  }
  parentPort.postMessage({ done: true });
}
